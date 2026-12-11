import { captureCommand } from "../scan/types.ts";
import { parsePlistDict, parsePlistRecordArray, type PlistRecord } from "./plist-parser.ts";

export interface GroupMember {
  readonly name: string;
  readonly uid: number;
}

export type GroupMembersLookupResult =
  | { readonly ok: true; readonly groupName: string; readonly members: readonly GroupMember[] }
  | { readonly ok: false; readonly groupName?: string; readonly reason: string };

interface DsCommandResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

export type RunDsclFn = (args: readonly string[]) => Promise<DsCommandResult>;

interface MacOsUserRecord {
  readonly name: string;
  readonly aliases: readonly string[];
  readonly uid: number;
  readonly primaryGid: number | null;
  readonly uuid: string | null;
}

interface MacOsGroupRecord {
  readonly key: string;
  readonly name: string;
  readonly aliases: readonly string[];
  readonly gid: number | null;
  readonly uuid: string | null;
  readonly groupMembership: readonly string[];
  readonly groupMembers: readonly string[];
  readonly nestedGroups: readonly string[];
  readonly comments: readonly string[];
}

export interface MacOsDirectorySnapshot {
  readonly usersByName: ReadonlyMap<string, MacOsUserRecord>;
  readonly usersByUuid: ReadonlyMap<string, MacOsUserRecord>;
  readonly usersByPrimaryGid: ReadonlyMap<number, readonly MacOsUserRecord[]>;
  readonly groupsByGid: ReadonlyMap<number, readonly MacOsGroupRecord[]>;
  readonly groupsByUuid: ReadonlyMap<string, MacOsGroupRecord>;
}

const DSCL_BIN = "/usr/bin/dscl";
const LOCAL_DEFAULT_NODE = "/Local/Default";

const DYNAMIC_GROUP_NAMES: ReadonlySet<string> = new Set([
  "everyone", "authedusers", "interactusers", "netusers", "consoleusers", "localaccounts", "netaccounts",
]);

const DYNAMIC_GROUP_GIDS: ReadonlySet<number> = new Set([12, 50, 51, 52, 53, 61, 62]);

function parseSignedInt(raw: string | undefined): number | null {
  if (raw === undefined || !/^-?\d+$/u.test(raw.trim())) return null;
  const parsed = Number(raw.trim());
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function readAttr(record: PlistRecord, shortName: string): readonly string[] {
  return record[`dsAttrTypeStandard:${shortName}`] ?? record[shortName] ?? [];
}

function readTrimmedAttr(record: PlistRecord, shortName: string, upper = false): readonly string[] {
  return readAttr(record, shortName)
    .map((s) => (upper ? s.trim().toUpperCase() : s.trim()))
    .filter((s) => s.length > 0);
}

function parseUserRecord(record: PlistRecord): MacOsUserRecord | null {
  const aliases = readTrimmedAttr(record, "RecordName");
  const name = aliases[0];
  const uid = parseSignedInt(readAttr(record, "UniqueID")[0]);
  if (name === undefined || uid === null) return null;
  return {
    name,
    aliases,
    uid,
    primaryGid: parseSignedInt(readAttr(record, "PrimaryGroupID")[0]),
    uuid: readTrimmedAttr(record, "GeneratedUID", true)[0] ?? null,
  };
}

function parseGroupRecord(record: PlistRecord, index: number): MacOsGroupRecord | null {
  const aliases = readTrimmedAttr(record, "RecordName");
  const name = aliases[0];
  if (name === undefined) return null;
  const uuid = readTrimmedAttr(record, "GeneratedUID", true)[0] ?? null;
  return {
    key: uuid ?? `group#${String(index)}:${name}`,
    name,
    aliases,
    gid: parseSignedInt(readAttr(record, "PrimaryGroupID")[0]),
    uuid,
    groupMembership: readTrimmedAttr(record, "GroupMembership"),
    groupMembers: readTrimmedAttr(record, "GroupMembers", true),
    nestedGroups: readTrimmedAttr(record, "NestedGroups", true),
    comments: readAttr(record, "Comment"),
  };
}

type IndexResult<T> = ({ readonly ok: true } & T) | { readonly ok: false; readonly reason: string };

function indexUsers(records: readonly PlistRecord[]): IndexResult<{
  readonly usersByName: ReadonlyMap<string, MacOsUserRecord>;
  readonly usersByUuid: ReadonlyMap<string, MacOsUserRecord>;
  readonly usersByPrimaryGid: ReadonlyMap<number, readonly MacOsUserRecord[]>;
}> {
  const usersByName = new Map<string, MacOsUserRecord>();
  const usersByUuid = new Map<string, MacOsUserRecord>();
  const usersByPrimaryGid = new Map<number, MacOsUserRecord[]>();
  for (const rawUser of records) {
    const user = parseUserRecord(rawUser);
    if (user === null) return { ok: false, reason: "目录服务用户记录缺少 RecordName 或合法 UniqueID" };
    for (const alias of user.aliases) usersByName.set(alias, user);
    if (user.uuid !== null) usersByUuid.set(user.uuid, user);
    if (user.primaryGid !== null) {
      const list = usersByPrimaryGid.get(user.primaryGid) ?? [];
      list.push(user);
      usersByPrimaryGid.set(user.primaryGid, list);
    }
  }
  return { ok: true, usersByName, usersByUuid, usersByPrimaryGid };
}

function indexGroups(records: readonly PlistRecord[]): IndexResult<{
  readonly groupsByGid: ReadonlyMap<number, readonly MacOsGroupRecord[]>;
  readonly groupsByUuid: ReadonlyMap<string, MacOsGroupRecord>;
}> {
  const groupsByGid = new Map<number, MacOsGroupRecord[]>();
  const groupsByUuid = new Map<string, MacOsGroupRecord>();
  for (const [index, rawGroup] of records.entries()) {
    const group = parseGroupRecord(rawGroup, index);
    if (group === null) return { ok: false, reason: "目录服务组记录缺少 RecordName" };
    if (group.gid !== null) {
      const list = groupsByGid.get(group.gid) ?? [];
      list.push(group);
      groupsByGid.set(group.gid, list);
    }
    if (group.uuid !== null) groupsByUuid.set(group.uuid, group);
  }
  return { ok: true, groupsByGid, groupsByUuid };
}

export function buildMacOsDirectorySnapshot(params: {
  readonly groupsXml: string;
  readonly usersXml: string;
}): IndexResult<{ readonly snapshot: MacOsDirectorySnapshot }> {
  const parsedGroups = parsePlistRecordArray(params.groupsXml);
  if (!parsedGroups.ok) return parsedGroups;
  const parsedUsers = parsePlistRecordArray(params.usersXml);
  if (!parsedUsers.ok) return parsedUsers;
  const users = indexUsers(parsedUsers.records);
  if (!users.ok) return users;
  const groups = indexGroups(parsedGroups.records);
  if (!groups.ok) return groups;
  return { ok: true, snapshot: { ...users, ...groups } };
}

function isSystemCalculatedGroup(group: MacOsGroupRecord): boolean {
  if (group.gid !== null && DYNAMIC_GROUP_GIDS.has(group.gid)) return true;
  if (group.aliases.some((alias) => DYNAMIC_GROUP_NAMES.has(alias.toLowerCase()))) return true;
  return group.comments.some((comment) => /calculated by system/iu.test(comment));
}

function addUserMember(membersByUid: Map<number, GroupMember>, user: MacOsUserRecord): void {
  if (!membersByUid.has(user.uid)) {
    membersByUid.set(user.uid, { name: user.name, uid: user.uid });
  }
}

function resolveMembershipNames(
  names: readonly string[],
  rootGroupName: string,
  snapshot: MacOsDirectorySnapshot,
  membersByUid: Map<number, GroupMember>,
): GroupMembersLookupResult | null {
  for (const shortName of names) {
    const user = snapshot.usersByName.get(shortName);
    if (user === undefined) {
      return { ok: false, groupName: rootGroupName, reason: `组成员账号 ${shortName} 无法在本地目录解析为 UID` };
    }
    addUserMember(membersByUid, user);
  }
  return null;
}

function resolveMemberUuids(
  uuids: readonly string[],
  rootGroupName: string,
  snapshot: MacOsDirectorySnapshot,
  membersByUid: Map<number, GroupMember>,
  queue: MacOsGroupRecord[],
): GroupMembersLookupResult | null {
  for (const memberUuid of uuids) {
    const user = snapshot.usersByUuid.get(memberUuid);
    if (user !== undefined) {
      addUserMember(membersByUid, user);
      continue;
    }
    const nested = snapshot.groupsByUuid.get(memberUuid);
    if (nested === undefined) {
      return { ok: false, groupName: rootGroupName, reason: `组成员 UUID ${memberUuid} 无法在本地目录解析` };
    }
    queue.push(nested);
  }
  return null;
}

function resolveNestedGroupUuids(
  uuids: readonly string[],
  rootGroupName: string,
  snapshot: MacOsDirectorySnapshot,
  queue: MacOsGroupRecord[],
): GroupMembersLookupResult | null {
  for (const nestedUuid of uuids) {
    const nested = snapshot.groupsByUuid.get(nestedUuid);
    if (nested === undefined) {
      return { ok: false, groupName: rootGroupName, reason: `嵌套组 UUID ${nestedUuid} 无法在本地目录解析` };
    }
    queue.push(nested);
  }
  return null;
}

function collectSingleGroupMembers(
  group: MacOsGroupRecord,
  rootGroupName: string,
  snapshot: MacOsDirectorySnapshot,
  membersByUid: Map<number, GroupMember>,
  queue: MacOsGroupRecord[],
): GroupMembersLookupResult | null {
  if (isSystemCalculatedGroup(group)) {
    return { ok: false, groupName: rootGroupName, reason: `包含系统动态计算成员的组（${group.name}），无法确认独占` };
  }
  if (group.gid !== null) {
    for (const user of snapshot.usersByPrimaryGid.get(group.gid) ?? []) addUserMember(membersByUid, user);
  }
  return (
    resolveMembershipNames(group.groupMembership, rootGroupName, snapshot, membersByUid) ??
    resolveMemberUuids(group.groupMembers, rootGroupName, snapshot, membersByUid, queue) ??
    resolveNestedGroupUuids(group.nestedGroups, rootGroupName, snapshot, queue)
  );
}

export function resolveMacOsGroupMembers(
  snapshot: MacOsDirectorySnapshot,
  gid: number,
): GroupMembersLookupResult {
  const matched = snapshot.groupsByGid.get(gid) ?? [];
  const rootGroup = matched[0];
  if (rootGroup === undefined) {
    return { ok: false, reason: `本地目录服务中未找到 gid=${String(gid)} 对应的组记录` };
  }
  if (matched.length > 1) {
    return { ok: false, groupName: rootGroup.name, reason: `本地目录服务中存在多个 gid=${String(gid)} 的组记录` };
  }
  const visited = new Set<string>();
  const membersByUid = new Map<number, GroupMember>();
  const queue: MacOsGroupRecord[] = [rootGroup];
  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined || visited.has(current.key)) continue;
    visited.add(current.key);
    const err = collectSingleGroupMembers(current, rootGroup.name, snapshot, membersByUid, queue);
    if (err !== null) return err;
  }
  return { ok: true, groupName: rootGroup.name, members: [...membersByUid.values()] };
}

export function validateLocalOnlySearchPath(searchPathXml: string): string | null {
  const parsed = parsePlistDict(searchPathXml);
  if (!parsed.ok) return `无法解析目录服务搜索路径（${parsed.reason}）`;
  const nodes = readTrimmedAttr(parsed.record, "CSPSearchPath");
  if (nodes.length === 0) return "目录服务搜索路径为空";
  const nonLocal = nodes.filter((node) => node !== LOCAL_DEFAULT_NODE);
  return nonLocal.length > 0 ? `目录服务包含非本地搜索节点（${nonLocal.join("、")}），无法确认独占成员` : null;
}

const GROUP_DSCL_ARGS: readonly string[] = [
  "-plist", ".", "-readall", "/Groups",
  "PrimaryGroupID", "RecordName", "GeneratedUID",
  "GroupMembership", "GroupMembers", "NestedGroups", "Comment",
];
const USER_DSCL_ARGS: readonly string[] = [
  "-plist", ".", "-readall", "/Users", "RecordName", "UniqueID", "PrimaryGroupID", "GeneratedUID",
];

function defaultRunDscl(args: readonly string[]): Promise<DsCommandResult> {
  return captureCommand(DSCL_BIN, args, "/", { PATH: "/usr/bin:/bin" });
}

function makeAlwaysFailLookup(reason: string): (gid: number) => GroupMembersLookupResult {
  return (): GroupMembersLookupResult => ({ ok: false, reason });
}

export async function loadMacOsGroupMembersLookup(
  runDscl: RunDsclFn = defaultRunDscl,
): Promise<(gid: number) => GroupMembersLookupResult> {
  const [searchRes, groupsRes, usersRes] = await Promise.all([
    runDscl(["-plist", "/Search", "-read", "/", "CSPSearchPath"]),
    runDscl(GROUP_DSCL_ARGS),
    runDscl(USER_DSCL_ARGS),
  ]);
  if (searchRes.exitCode !== 0) {
    return makeAlwaysFailLookup(`读取目录服务搜索路径失败（exit=${String(searchRes.exitCode)}）`);
  }
  const searchErr = validateLocalOnlySearchPath(searchRes.stdout);
  if (searchErr !== null) return makeAlwaysFailLookup(searchErr);
  if (groupsRes.exitCode !== 0 || usersRes.exitCode !== 0) {
    return makeAlwaysFailLookup("读取本地目录服务用户或组记录失败");
  }
  const built = buildMacOsDirectorySnapshot({ groupsXml: groupsRes.stdout, usersXml: usersRes.stdout });
  if (!built.ok) return makeAlwaysFailLookup(built.reason);

  const cache = new Map<number, GroupMembersLookupResult>();
  return (gid: number): GroupMembersLookupResult => {
    const cached = cache.get(gid);
    if (cached !== undefined) return cached;
    const resolved = resolveMacOsGroupMembers(built.snapshot, gid);
    cache.set(gid, resolved);
    return resolved;
  };
}
