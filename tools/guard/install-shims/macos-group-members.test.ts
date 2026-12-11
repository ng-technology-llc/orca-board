import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  buildMacOsDirectorySnapshot,
  loadMacOsGroupMembersLookup,
  resolveMacOsGroupMembers,
  validateLocalOnlySearchPolicy,
  type GroupMember,
  type GroupMembersLookupResult,
  type MacOsDirectorySnapshot,
  type RunDsclJsonFn,
} from "./macos-group-members.ts";
import { checkBinaryPathTrust, evaluateStatTrust } from "./shim-probes.ts";

type RecordObj = Readonly<Record<string, readonly string[]>>;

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

const LOCAL_SEARCH_JSON = JSON.stringify({
  "dsAttrTypeStandard:SearchPolicy": ["dsAttrTypeStandard:NSPSearchPath"],
  "dsAttrTypeStandard:SearchPath": ["/Local/Default"],
  "dsAttrTypeStandard:NSPSearchPath": ["/Local/Default"],
  "dsAttrTypeStandard:CSPSearchPath": ["/Local/Default"],
  "dsAttrTypeStandard:LSPSearchPath": ["/Local/Default"],
});

const SAMPLE_USERS: readonly RecordObj[] = [
  { "dsAttrTypeStandard:RecordName": ["root"], "dsAttrTypeStandard:UniqueID": ["0"], "dsAttrTypeStandard:PrimaryGroupID": ["0"], "dsAttrTypeStandard:GeneratedUID": ["UUUU-0000"] },
  { "dsAttrTypeStandard:RecordName": ["nobody"], "dsAttrTypeStandard:UniqueID": ["-2"], "dsAttrTypeStandard:PrimaryGroupID": ["-2"], "dsAttrTypeStandard:GeneratedUID": ["UUUU-NOBODY"] },
  { "dsAttrTypeStandard:RecordName": ["alice"], "dsAttrTypeStandard:UniqueID": ["501"], "dsAttrTypeStandard:PrimaryGroupID": ["20"], "dsAttrTypeStandard:GeneratedUID": ["UUUU-ALICE"] },
  { "dsAttrTypeStandard:RecordName": ["bob"], "dsAttrTypeStandard:UniqueID": ["502"], "dsAttrTypeStandard:PrimaryGroupID": ["20"], "dsAttrTypeStandard:GeneratedUID": ["UUUU-BOB"] },
];

const SAMPLE_GROUPS: readonly RecordObj[] = [
  { "dsAttrTypeStandard:RecordName": ["wheel"], "dsAttrTypeStandard:PrimaryGroupID": ["0"], "dsAttrTypeStandard:GeneratedUID": ["GGGG-WHEEL"], "dsAttrTypeStandard:GroupMembership": ["root"] },
  { "dsAttrTypeStandard:RecordName": ["admin", "BUILTIN\\Administrators"], "dsAttrTypeStandard:PrimaryGroupID": ["80"], "dsAttrTypeStandard:GeneratedUID": ["GGGG-ADMIN"], "dsAttrTypeStandard:GroupMembership": ["root", "alice"], "dsAttrTypeStandard:GroupMembers": ["uuuu-0000", "UUUU-ALICE"] },
  { "dsAttrTypeStandard:RecordName": ["staff"], "dsAttrTypeStandard:PrimaryGroupID": ["20"], "dsAttrTypeStandard:GeneratedUID": ["GGGG-STAFF"], "dsAttrTypeStandard:GroupMembership": ["root"] },
  { "dsAttrTypeStandard:RecordName": ["outer-nested"], "dsAttrTypeStandard:PrimaryGroupID": ["300"], "dsAttrTypeStandard:GeneratedUID": ["GGGG-OUTER"], "dsAttrTypeStandard:GroupMembership": ["alice"], "dsAttrTypeStandard:NestedGroups": ["GGGG-INNER"] },
  { "dsAttrTypeStandard:RecordName": ["inner-nested"], "dsAttrTypeStandard:PrimaryGroupID": ["301"], "dsAttrTypeStandard:GeneratedUID": ["GGGG-INNER"], "dsAttrTypeStandard:GroupMembers": ["UUUU-BOB"], "dsAttrTypeStandard:NestedGroups": ["GGGG-OUTER"] },
  { "dsAttrTypeStandard:RecordName": ["everyone"], "dsAttrTypeStandard:PrimaryGroupID": ["12"], "dsAttrTypeStandard:GeneratedUID": ["GGGG-EVERYONE"], "dsAttrTypeStandard:Comment": ["Group membership calculated by system"] },
  { "dsAttrTypeStandard:RecordName": ["nests-dynamic"], "dsAttrTypeStandard:PrimaryGroupID": ["302"], "dsAttrTypeStandard:GeneratedUID": ["GGGG-NESTS-DYN"], "dsAttrTypeStandard:NestedGroups": ["GGGG-EVERYONE"] },
  { "dsAttrTypeStandard:RecordName": ["dangling-member"], "dsAttrTypeStandard:PrimaryGroupID": ["303"], "dsAttrTypeStandard:GeneratedUID": ["GGGG-DANGLING"], "dsAttrTypeStandard:GroupMembership": ["ghost-user"] },
  { "dsAttrTypeStandard:RecordName": ["dangling-nested"], "dsAttrTypeStandard:PrimaryGroupID": ["304"], "dsAttrTypeStandard:GeneratedUID": ["GGGG-DANGLING-NEST"], "dsAttrTypeStandard:NestedGroups": ["GGGG-DOES-NOT-EXIST"] },
];

function makeFakeDsclJson(overrides?: Partial<Record<"search" | "groups" | "users", { exitCode: number; stdout: string; timedOut?: boolean }>>): RunDsclJsonFn {
  return (args) => {
    if (args.includes("SearchPolicy")) {
      return Promise.resolve({ stderr: "", ...(overrides?.search ?? { exitCode: 0, stdout: LOCAL_SEARCH_JSON }) });
    }
    if (args.includes("/Groups")) {
      return Promise.resolve({ stderr: "", ...(overrides?.groups ?? { exitCode: 0, stdout: JSON.stringify(SAMPLE_GROUPS) }) });
    }
    return Promise.resolve({ stderr: "", ...(overrides?.users ?? { exitCode: 0, stdout: JSON.stringify(SAMPLE_USERS) }) });
  };
}

it("macOS 目录解析：独占 admin 放行，PrimaryGroupID 共享组、循环嵌套组、动态组与悬空引用全部按规则判对", async () => {
  const lookup = await loadMacOsGroupMembersLookup(makeFakeDsclJson());
  expect(lookup(80)).toEqual({
    ok: true,
    groupName: "admin",
    members: [{ name: "root", uid: 0 }, { name: "alice", uid: 501 }],
  });
  expect(requireOkMembers(lookup(20)).map((m) => m.uid).sort((a, b) => a - b)).toEqual([0, 501, 502]);
  expect(requireOkMembers(lookup(300)).map((m) => m.uid).sort((a, b) => a - b)).toEqual([501, 502]);
  expect(lookup(12)).toMatchObject({ ok: false, groupName: "everyone" });
  expect(lookup(302)).toMatchObject({ ok: false, groupName: "nests-dynamic" });
  expect(lookup(303)).toMatchObject({ ok: false, groupName: "dangling-member" });
  expect(lookup(304)).toMatchObject({ ok: false, groupName: "dangling-nested" });
  expect(lookup(9999)).toMatchObject({ ok: false });

  const policy = { currentUid: 501, currentGid: 20, isExclusiveUserPrivateGroup: (): boolean => false, lookupGroupMembers: lookup };
  expect(evaluateStatTrust({ targetPath: "/opt/homebrew/bin", uid: 501, gid: 80, mode: 0o40775, kindLabel: "父目录", policy })).toBeNull();
  expect(evaluateStatTrust({ targetPath: "/opt/homebrew/bin", uid: 501, gid: 20, mode: 0o40775, kindLabel: "父目录", policy })).toContain("staff");
  expect(evaluateStatTrust({ targetPath: "/opt/homebrew/bin", uid: 501, gid: 300, mode: 0o40775, kindLabel: "父目录", policy })).toContain("outer-nested");
  expect(evaluateStatTrust({ targetPath: "/opt/homebrew/bin", uid: 501, gid: 12, mode: 0o40775, kindLabel: "父目录", policy })).toContain("everyone");
});

it("重复账号名、重复账号 UUID 与重复组 UUID 一律拒，不让后一条静默覆盖前一条", () => {
  const dupNameUsers: readonly RecordObj[] = [
    ...SAMPLE_USERS,
    { "dsAttrTypeStandard:RecordName": ["bob"], "dsAttrTypeStandard:UniqueID": ["501"], "dsAttrTypeStandard:PrimaryGroupID": ["20"], "dsAttrTypeStandard:GeneratedUID": ["UUUU-BOB-SHADOW"] },
  ];
  expect(buildMacOsDirectorySnapshot({ groupsJson: JSON.stringify(SAMPLE_GROUPS), usersJson: JSON.stringify(dupNameUsers) }).ok).toBe(false);

  const dupUserUuid: readonly RecordObj[] = [
    ...SAMPLE_USERS,
    { "dsAttrTypeStandard:RecordName": ["shadow"], "dsAttrTypeStandard:UniqueID": ["501"], "dsAttrTypeStandard:PrimaryGroupID": ["20"], "dsAttrTypeStandard:GeneratedUID": ["UUUU-BOB"] },
  ];
  expect(buildMacOsDirectorySnapshot({ groupsJson: JSON.stringify(SAMPLE_GROUPS), usersJson: JSON.stringify(dupUserUuid) }).ok).toBe(false);

  const dupGroupUuid: readonly RecordObj[] = [
    ...SAMPLE_GROUPS,
    { "dsAttrTypeStandard:RecordName": ["empty-shadow"], "dsAttrTypeStandard:PrimaryGroupID": ["399"], "dsAttrTypeStandard:GeneratedUID": ["GGGG-INNER"] },
  ];
  expect(buildMacOsDirectorySnapshot({ groupsJson: JSON.stringify(dupGroupUuid), usersJson: JSON.stringify(SAMPLE_USERS) }).ok).toBe(false);
});

it("非法 PrimaryGroupID、空用户列表与畸形 JSON 均按 fail-closed 拒绝且不抛异常", () => {
  const badUserPgid: readonly RecordObj[] = [
    ...SAMPLE_USERS,
    { "dsAttrTypeStandard:RecordName": ["charlie"], "dsAttrTypeStandard:UniqueID": ["503"], "dsAttrTypeStandard:PrimaryGroupID": ["abc"], "dsAttrTypeStandard:GeneratedUID": ["UUUU-CHARLIE"] },
  ];
  expect(buildMacOsDirectorySnapshot({ groupsJson: JSON.stringify(SAMPLE_GROUPS), usersJson: JSON.stringify(badUserPgid) }).ok).toBe(false);

  const badGroupPgid: readonly RecordObj[] = [
    ...SAMPLE_GROUPS,
    { "dsAttrTypeStandard:RecordName": ["badgrp"], "dsAttrTypeStandard:PrimaryGroupID": ["not-a-gid"] },
  ];
  expect(buildMacOsDirectorySnapshot({ groupsJson: JSON.stringify(badGroupPgid), usersJson: JSON.stringify(SAMPLE_USERS) }).ok).toBe(false);

  expect(buildMacOsDirectorySnapshot({ groupsJson: JSON.stringify(SAMPLE_GROUPS), usersJson: "[]" }).ok).toBe(false);
  expect(buildMacOsDirectorySnapshot({ groupsJson: "{not-json", usersJson: JSON.stringify(SAMPLE_USERS) }).ok).toBe(false);
  expect(buildMacOsDirectorySnapshot({ groupsJson: JSON.stringify([{ k: [123] }]), usersJson: JSON.stringify(SAMPLE_USERS) }).ok).toBe(false);
});

it("有 lookupGroupMembers 时 root:wheel（gid=0）也须核对成员：含其他账号照拒、仅 root 放行", () => {
  const sharedWheelPolicy = {
    currentUid: 501,
    currentGid: 20,
    isExclusiveUserPrivateGroup: (): boolean => false,
    lookupGroupMembers: (gid: number): GroupMembersLookupResult =>
      gid === 0
        ? { ok: true, groupName: "wheel", members: [{ name: "root", uid: 0 }, { name: "bob", uid: 502 }] }
        : { ok: false, reason: "unexpected" },
  };
  const err = evaluateStatTrust({ targetPath: "/usr/local/bin", uid: 0, gid: 0, mode: 0o40775, kindLabel: "父目录", policy: sharedWheelPolicy });
  expect(err).toContain("/usr/local/bin");
  expect(err).toContain("wheel");

  const rootOnlyWheelPolicy = {
    ...sharedWheelPolicy,
    lookupGroupMembers: (gid: number): GroupMembersLookupResult =>
      gid === 0
        ? { ok: true, groupName: "wheel", members: [{ name: "root", uid: 0 }] }
        : { ok: false, reason: "unexpected" },
  };
  expect(evaluateStatTrust({ targetPath: "/usr/local/bin", uid: 0, gid: 0, mode: 0o40775, kindLabel: "父目录", policy: rootOnlyWheelPolicy })).toBeNull();
});

it("SearchPolicy/SearchPath 非本地、目录超时、重复 gid 与命令失败均按 fail-closed 拒绝", async () => {
  expect(validateLocalOnlySearchPolicy(LOCAL_SEARCH_JSON)).toBeNull();
  // 搜索策略为自动（NSPSearchPath）时，即使 CSPSearchPath 仅 /Local/Default，只要 SearchPath/NSPSearchPath 含网络节点也必须拒
  const autoNetworkJson = JSON.stringify({
    "dsAttrTypeStandard:SearchPolicy": ["dsAttrTypeStandard:NSPSearchPath"],
    "dsAttrTypeStandard:SearchPath": ["/Local/Default", "/Active Directory/CORP"],
    "dsAttrTypeStandard:NSPSearchPath": ["/Local/Default", "/Active Directory/CORP"],
    "dsAttrTypeStandard:CSPSearchPath": ["/Local/Default"],
  });
  expect(validateLocalOnlySearchPolicy(autoNetworkJson)).toContain("/Active Directory/CORP");
  expect(validateLocalOnlySearchPolicy(JSON.stringify({ "dsAttrTypeStandard:SearchPath": ["/Local/Default"] }))).toContain("SearchPolicy");

  const adLookup = await loadMacOsGroupMembersLookup(makeFakeDsclJson({ search: { exitCode: 0, stdout: autoNetworkJson } }));
  expect(adLookup(80)).toMatchObject({ ok: false });

  const timeoutLookup = await loadMacOsGroupMembersLookup(makeFakeDsclJson({ groups: { exitCode: 124, stdout: "", timedOut: true } }));
  expect(timeoutLookup(80)).toMatchObject({ ok: false });

  const failLookup = await loadMacOsGroupMembersLookup(makeFakeDsclJson({ groups: { exitCode: 1, stdout: "" } }));
  expect(failLookup(80)).toMatchObject({ ok: false });

  const dupGroupsJson = JSON.stringify([
    { "dsAttrTypeStandard:RecordName": ["dup1"], "dsAttrTypeStandard:PrimaryGroupID": ["80"] },
    { "dsAttrTypeStandard:RecordName": ["dup2"], "dsAttrTypeStandard:PrimaryGroupID": ["80"] },
  ]);
  const snapshot = requireOkSnapshot(buildMacOsDirectorySnapshot({ groupsJson: dupGroupsJson, usersJson: JSON.stringify(SAMPLE_USERS) }));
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
