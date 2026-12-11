// #497 验收预写：第 2 条（组里还有当前账号和 root 以外的账号时照拒，报错写清是哪个目录、哪个组；
// 查不清组成员时也拒；不改真系统的组）。
// 只喂假的「组里有谁」结果，不碰真系统的组、不起子进程，Linux CI 上照跑。
//
// 测试假定的接口（macOS 上怎么查组成员由实现自己定，这里只约定查到的结果怎么交给判断）：
// - evaluateStatTrust({ targetPath, uid, gid, mode, kindLabel, policy }) 入参不变，返回报错文字或 null
//   （同步、异步都行，测试按 Promise.resolve 包一层再等）；它只看传入的 policy，不看当前跑在什么平台上。
// - policy 在现有字段（currentUid、currentGid、isExclusiveUserPrivateGroup）之外带
//   lookupGroupMembers(gid)，同步返回（类型可写成「值或 Promise」）：
//     { ok: true, groupName, members: [{ name, uid }…] }  查清了：members 是所有能经这个组写的账号
//                                                         （直接成员、嵌套组里的成员、主组是它的账号都算）；
//     { ok: false, groupName?, reason }                     查不清。
//   成员按 uid 比：只有 0（root）和 policy.currentUid 才算自己人。
import { expect, it } from "vitest";
import { evaluateStatTrust } from "./shim-probes.ts";

interface GroupMember {
  readonly name: string;
  readonly uid: number;
}

type GroupMembersLookup =
  | { readonly ok: true; readonly groupName: string; readonly members: readonly GroupMember[] }
  | { readonly ok: false; readonly groupName?: string; readonly reason: string };

const ME: GroupMember = { name: "alice", uid: 501 };
const ROOT: GroupMember = { name: "root", uid: 0 };
const OTHER: GroupMember = { name: "bob", uid: 502 };
const MY_PRIMARY_GID = 20;
const SHARED_GID = 4242;
const SHARED_GROUP_NAME = "fake-shared-grp";
const UNKNOWN_GID = 4243;
const BREW_BIN = "/opt/fake-brew/bin";
const GROUP_WRITABLE_DIR_MODE = 0o40775;

function policyWithGroupLookup(lookup: (gid: number) => GroupMembersLookup) {
  return {
    currentUid: ME.uid,
    currentGid: MY_PRIMARY_GID,
    isExclusiveUserPrivateGroup: (): boolean => false,
    lookupGroupMembers: lookup,
  };
}

function judgeBrewBin(params: {
  readonly ownerUid: number;
  readonly gid: number;
  readonly lookup: (gid: number) => GroupMembersLookup;
}): Promise<string | null> {
  return Promise.resolve(evaluateStatTrust({
    targetPath: BREW_BIN,
    uid: params.ownerUid,
    gid: params.gid,
    mode: GROUP_WRITABLE_DIR_MODE,
    kindLabel: "父目录",
    policy: policyWithGroupLookup(params.lookup),
  }));
}

function expectRejectionNaming(result: string | null, groupPattern: RegExp): void {
  expect(result, "应拒绝，实际放行了").not.toBeNull();
  expect(result ?? "").toContain(BREW_BIN);
  expect(result ?? "").toMatch(groupPattern);
}

it("#497 第 2 条：组里还有当前账号和 root 以外的账号时照拒，报错写清是哪个目录、哪个组", async () => {
  const sharedLookup = (gid: number): GroupMembersLookup =>
    gid === SHARED_GID
      ? { ok: true, groupName: SHARED_GROUP_NAME, members: [ROOT, ME, OTHER] }
      : { ok: false, reason: `没料到会查 gid=${String(gid)}` };
  const groupPattern = new RegExp(`${SHARED_GROUP_NAME}|\\b${String(SHARED_GID)}\\b`, "u");

  expectRejectionNaming(await judgeBrewBin({ ownerUid: ME.uid, gid: SHARED_GID, lookup: sharedLookup }), groupPattern);
  expectRejectionNaming(await judgeBrewBin({ ownerUid: ROOT.uid, gid: SHARED_GID, lookup: sharedLookup }), groupPattern);

  const nonRootOtherOnly = (gid: number): GroupMembersLookup =>
    gid === SHARED_GID
      ? { ok: true, groupName: SHARED_GROUP_NAME, members: [ME, OTHER] }
      : { ok: false, reason: `没料到会查 gid=${String(gid)}` };
  expectRejectionNaming(await judgeBrewBin({ ownerUid: ME.uid, gid: SHARED_GID, lookup: nonRootOtherOnly }), groupPattern);

  // 对照：同一个组只有 root 和当前账号时放行，说明上面拒是因为组里多了别人
  const exclusiveLookup = (gid: number): GroupMembersLookup =>
    gid === SHARED_GID
      ? { ok: true, groupName: SHARED_GROUP_NAME, members: [ROOT, ME] }
      : { ok: false, reason: `没料到会查 gid=${String(gid)}` };
  expect(await judgeBrewBin({ ownerUid: ME.uid, gid: SHARED_GID, lookup: exclusiveLookup })).toBeNull();
});

it("#497 第 2 条：查不清组成员时也拒，报错写清是哪个目录、哪个组", async () => {
  const unknownNoName = (): GroupMembersLookup => ({ ok: false, reason: "目录服务查询失败" });
  expectRejectionNaming(
    await judgeBrewBin({ ownerUid: ME.uid, gid: UNKNOWN_GID, lookup: unknownNoName }),
    new RegExp(`\\b${String(UNKNOWN_GID)}\\b`, "u"),
  );

  const unknownWithName = (): GroupMembersLookup => ({
    ok: false,
    groupName: "fake-nested-grp",
    reason: "嵌套组解析不出来",
  });
  expectRejectionNaming(
    await judgeBrewBin({ ownerUid: ME.uid, gid: UNKNOWN_GID, lookup: unknownWithName }),
    new RegExp(`fake-nested-grp|\\b${String(UNKNOWN_GID)}\\b`, "u"),
  );

  // 对照：同一个组查清了、只有当前账号时放行，说明上面拒是因为查不清
  const exclusiveLookup = (): GroupMembersLookup => ({ ok: true, groupName: "fake-nested-grp", members: [ME] });
  expect(await judgeBrewBin({ ownerUid: ME.uid, gid: UNKNOWN_GID, lookup: exclusiveLookup })).toBeNull();
});
