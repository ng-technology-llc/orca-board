import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  buildMacOsDirectorySnapshot,
  loadMacOsGroupMembersLookup,
  resolveMacOsGroupMembers,
  validateLocalOnlySearchPath,
  type GroupMember,
  type GroupMembersLookupResult,
  type MacOsDirectorySnapshot,
  type RunDsclFn,
} from "./macos-group-members.ts";
import { parsePlistDict, parsePlistRecordArray } from "./plist-parser.ts";
import { checkBinaryPathTrust, evaluateStatTrust } from "./shim-probes.ts";

function requireOkMembers(result: GroupMembersLookupResult): readonly GroupMember[] {
  if (!result.ok) throw new Error(`预期查清组成员，实际失败：${result.reason}`);
  return result.members;
}

function requireOkSnapshot(
  result: ReturnType<typeof buildMacOsDirectorySnapshot>,
): MacOsDirectorySnapshot {
  if (!result.ok) throw new Error(`预期构建目录快照成功，实际失败：${result.reason}`);
  return result.snapshot;
}

function xmlPlist(body: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0">${body}</plist>`;
}

function xmlDict(entries: Readonly<Record<string, readonly string[]>>): string {
  const parts = Object.entries(entries).map(
    ([k, vals]) => `<key>${k}</key><array>${vals.map((v) => `<string>${v}</string>`).join("")}</array>`,
  );
  return `<dict>${parts.join("")}</dict>`;
}

const LOCAL_SEARCH_XML = xmlPlist(xmlDict({ "dsAttrTypeStandard:CSPSearchPath": ["/Local/Default"] }));

const SAMPLE_USERS_XML = xmlPlist(
  `<array>${[
    xmlDict({
      "dsAttrTypeStandard:RecordName": ["root"],
      "dsAttrTypeStandard:UniqueID": ["0"],
      "dsAttrTypeStandard:PrimaryGroupID": ["0"],
      "dsAttrTypeStandard:GeneratedUID": ["UUUU-0000"],
    }),
    xmlDict({
      "dsAttrTypeStandard:RecordName": ["nobody"],
      "dsAttrTypeStandard:UniqueID": ["-2"],
      "dsAttrTypeStandard:PrimaryGroupID": ["-2"],
      "dsAttrTypeStandard:GeneratedUID": ["UUUU-NOBODY"],
    }),
    xmlDict({
      "dsAttrTypeStandard:RecordName": ["alice"],
      "dsAttrTypeStandard:UniqueID": ["501"],
      "dsAttrTypeStandard:PrimaryGroupID": ["20"],
      "dsAttrTypeStandard:GeneratedUID": ["UUUU-ALICE"],
    }),
    xmlDict({
      "dsAttrTypeStandard:RecordName": ["bob"],
      "dsAttrTypeStandard:UniqueID": ["502"],
      "dsAttrTypeStandard:PrimaryGroupID": ["20"],
      "dsAttrTypeStandard:GeneratedUID": ["UUUU-BOB"],
    }),
  ].join("")}</array>`,
);

const SAMPLE_GROUPS_XML = xmlPlist(
  `<array>${[
    xmlDict({
      "dsAttrTypeStandard:RecordName": ["admin", "BUILTIN\\Administrators"],
      "dsAttrTypeStandard:PrimaryGroupID": ["80"],
      "dsAttrTypeStandard:GeneratedUID": ["GGGG-ADMIN"],
      "dsAttrTypeStandard:GroupMembership": ["root", "alice"],
      "dsAttrTypeStandard:GroupMembers": ["uuuu-0000", "UUUU-ALICE"],
    }),
    xmlDict({
      "dsAttrTypeStandard:RecordName": ["staff"],
      "dsAttrTypeStandard:PrimaryGroupID": ["20"],
      "dsAttrTypeStandard:GeneratedUID": ["GGGG-STAFF"],
      "dsAttrTypeStandard:GroupMembership": ["root"],
    }),
    xmlDict({
      "dsAttrTypeStandard:RecordName": ["outer-nested"],
      "dsAttrTypeStandard:PrimaryGroupID": ["300"],
      "dsAttrTypeStandard:GeneratedUID": ["GGGG-OUTER"],
      "dsAttrTypeStandard:GroupMembership": ["alice"],
      "dsAttrTypeStandard:NestedGroups": ["GGGG-INNER"],
    }),
    xmlDict({
      "dsAttrTypeStandard:RecordName": ["inner-nested"],
      "dsAttrTypeStandard:PrimaryGroupID": ["301"],
      "dsAttrTypeStandard:GeneratedUID": ["GGGG-INNER"],
      "dsAttrTypeStandard:GroupMembers": ["UUUU-BOB"],
      "dsAttrTypeStandard:NestedGroups": ["GGGG-OUTER"],
    }),
    xmlDict({
      "dsAttrTypeStandard:RecordName": ["everyone"],
      "dsAttrTypeStandard:PrimaryGroupID": ["12"],
      "dsAttrTypeStandard:GeneratedUID": ["GGGG-EVERYONE"],
      "dsAttrTypeStandard:Comment": ["Group membership calculated by system"],
    }),
    xmlDict({
      "dsAttrTypeStandard:RecordName": ["nests-dynamic"],
      "dsAttrTypeStandard:PrimaryGroupID": ["302"],
      "dsAttrTypeStandard:GeneratedUID": ["GGGG-NESTS-DYN"],
      "dsAttrTypeStandard:NestedGroups": ["GGGG-EVERYONE"],
    }),
    xmlDict({
      "dsAttrTypeStandard:RecordName": ["dangling-member"],
      "dsAttrTypeStandard:PrimaryGroupID": ["303"],
      "dsAttrTypeStandard:GeneratedUID": ["GGGG-DANGLING"],
      "dsAttrTypeStandard:GroupMembership": ["ghost-user"],
    }),
    xmlDict({
      "dsAttrTypeStandard:RecordName": ["dangling-nested"],
      "dsAttrTypeStandard:PrimaryGroupID": ["304"],
      "dsAttrTypeStandard:GeneratedUID": ["GGGG-DANGLING-NEST"],
      "dsAttrTypeStandard:NestedGroups": ["GGGG-DOES-NOT-EXIST"],
    }),
  ].join("")}</array>`,
);

function makeFakeDscl(overrides?: Partial<Record<"search" | "groups" | "users", { exitCode: number; stdout: string }>>): RunDsclFn {
  return (args) => {
    if (args.includes("CSPSearchPath")) {
      const res = overrides?.search ?? { exitCode: 0, stdout: LOCAL_SEARCH_XML };
      return Promise.resolve({ ...res, stderr: "" });
    }
    if (args.includes("/Groups")) {
      const res = overrides?.groups ?? { exitCode: 0, stdout: SAMPLE_GROUPS_XML };
      return Promise.resolve({ ...res, stderr: "" });
    }
    const res = overrides?.users ?? { exitCode: 0, stdout: SAMPLE_USERS_XML };
    return Promise.resolve({ ...res, stderr: "" });
  };
}

it("plist 解析器正确解码实体与空数组，并按 fail-closed 拒绝畸形 XML", () => {
  const dictRes = parsePlistDict(
    xmlPlist("<dict><key>k</key><array><string>a &amp; b</string></array><key>empty</key><array/></dict>"),
  );
  expect(dictRes).toEqual({ ok: true, record: { k: ["a & b"], empty: [] } });
  expect(parsePlistRecordArray(xmlPlist("<array/>"))).toEqual({ ok: true, records: [] });
  expect(parsePlistDict("<not-plist/>").ok).toBe(false);
  expect(parsePlistRecordArray(xmlPlist("<array><dict><key>a</key><integer>1</integer></dict></array>")).ok).toBe(false);
  expect(parsePlistRecordArray(xmlPlist("<array><dict></dict>garbage</array>")).ok).toBe(false);
});

it("macOS 目录解析：独占 admin 放行，PrimaryGroupID 共享组、循环嵌套组、动态组与悬空引用全部按规则判对", async () => {
  const lookup = await loadMacOsGroupMembersLookup(makeFakeDscl());

  expect(lookup(80)).toEqual({
    ok: true,
    groupName: "admin",
    members: [
      { name: "root", uid: 0 },
      { name: "alice", uid: 501 },
    ],
  });

  const staffMembers = requireOkMembers(lookup(20));
  expect(staffMembers.map((m) => m.uid).sort((a, b) => a - b)).toEqual([0, 501, 502]);

  // 循环嵌套组（outer <-> inner）不死循环且展开出 bob(502)
  const nestedMembers = requireOkMembers(lookup(300));
  expect(nestedMembers.map((m) => m.uid).sort((a, b) => a - b)).toEqual([501, 502]);

  // 系统动态计算组及其外层嵌套组均 fail-closed
  expect(lookup(12)).toMatchObject({ ok: false, groupName: "everyone" });
  expect(lookup(302)).toMatchObject({ ok: false, groupName: "nests-dynamic" });

  // 悬空用户名、悬空嵌套组 UUID、未找到 gid 均 fail-closed
  expect(lookup(303)).toMatchObject({ ok: false, groupName: "dangling-member" });
  expect(lookup(304)).toMatchObject({ ok: false, groupName: "dangling-nested" });
  expect(lookup(9999)).toMatchObject({ ok: false });

  // 与 evaluateStatTrust 联动：独占 admin(80) 0775 放行，staff(20) / outer-nested(300) / everyone(12) 均拒
  const policy = {
    currentUid: 501,
    currentGid: 20,
    isExclusiveUserPrivateGroup: (): boolean => false,
    lookupGroupMembers: lookup,
  };
  expect(evaluateStatTrust({ targetPath: "/opt/homebrew/bin", uid: 501, gid: 80, mode: 0o40775, kindLabel: "父目录", policy })).toBeNull();
  expect(evaluateStatTrust({ targetPath: "/opt/homebrew/bin", uid: 501, gid: 20, mode: 0o40775, kindLabel: "父目录", policy })).toContain("staff");
  expect(evaluateStatTrust({ targetPath: "/opt/homebrew/bin", uid: 501, gid: 300, mode: 0o40775, kindLabel: "父目录", policy })).toContain("outer-nested");
  expect(evaluateStatTrust({ targetPath: "/opt/homebrew/bin", uid: 501, gid: 12, mode: 0o40775, kindLabel: "父目录", policy })).toContain("everyone");
});

it("macOS 目录解析：非本地 CSPSearchPath、重复 gid 或 dscl 失败均按 fail-closed 拒绝", async () => {
  const adSearchXml = xmlPlist(
    xmlDict({ "dsAttrTypeStandard:CSPSearchPath": ["/Local/Default", "/Active Directory/CORP"] }),
  );
  expect(validateLocalOnlySearchPath(LOCAL_SEARCH_XML)).toBeNull();
  expect(validateLocalOnlySearchPath(adSearchXml)).toContain("/Active Directory/CORP");

  const adLookup = await loadMacOsGroupMembersLookup(makeFakeDscl({ search: { exitCode: 0, stdout: adSearchXml } }));
  expect(adLookup(80)).toMatchObject({ ok: false });

  const failLookup = await loadMacOsGroupMembersLookup(makeFakeDscl({ groups: { exitCode: 1, stdout: "" } }));
  expect(failLookup(80)).toMatchObject({ ok: false });

  const dupGroupsXml = xmlPlist(
    `<array>${[
      xmlDict({ "dsAttrTypeStandard:RecordName": ["dup1"], "dsAttrTypeStandard:PrimaryGroupID": ["80"] }),
      xmlDict({ "dsAttrTypeStandard:RecordName": ["dup2"], "dsAttrTypeStandard:PrimaryGroupID": ["80"] }),
    ].join("")}</array>`,
  );
  const snapshot = requireOkSnapshot(
    buildMacOsDirectorySnapshot({ groupsXml: dupGroupsXml, usersXml: SAMPLE_USERS_XML }),
  );
  expect(resolveMacOsGroupMembers(snapshot, 80)).toMatchObject({ ok: false, groupName: "dup1" });
});

it("符号链接目标在 0775 权限下按 lookupGroupMembers 判断独占放行、共享照拒（Linux CI 可覆现）", async () => {
  const root = await mkdtemp(join(tmpdir(), "orca-shim-probe-symlink-"));
  try {
    const cellarBin = join(root, "Cellar", "gh", "2.80.0", "bin");
    const brewBin = join(root, "bin");
    await mkdir(cellarBin, { recursive: true });
    await mkdir(brewBin, { recursive: true });
    const targetBin = join(cellarBin, "gh");
    await writeFile(targetBin, "#!/bin/sh\necho ok\n", "utf8");
    await chmod(targetBin, 0o775);
    const linkBin = join(brewBin, "gh");
    await symlink(targetBin, linkBin);

    const uid = typeof process.getuid === "function" ? process.getuid() : 0;
    const gid = typeof process.getgid === "function" ? process.getgid() : 0;
    const exclusivePolicy = {
      currentUid: uid,
      currentGid: gid + 1,
      isExclusiveUserPrivateGroup: (): boolean => false,
      lookupGroupMembers: () => ({ ok: true as const, groupName: "admin", members: [{ name: "root", uid: 0 }, { name: "me", uid }] }),
    };
    const sharedPolicy = {
      currentUid: uid,
      currentGid: gid + 1,
      isExclusiveUserPrivateGroup: (): boolean => false,
      lookupGroupMembers: () => ({
        ok: true as const,
        groupName: "admin",
        members: [{ name: "root", uid: 0 }, { name: "me", uid }, { name: "other", uid: uid + 1 }],
      }),
    };

    expect(await checkBinaryPathTrust(linkBin, { checkAncestors: false, policy: exclusivePolicy })).toBeNull();
    const sharedErr = await checkBinaryPathTrust(linkBin, { checkAncestors: false, policy: sharedPolicy });
    expect(sharedErr).toContain("admin");
    expect(sharedErr).toContain("other");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
