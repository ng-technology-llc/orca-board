import { parseJson } from "@orca-board/contract";
import { z } from "zod";
import { formatUnknownError } from "../../quality/check-shared.ts";

export interface GroupMember {
  readonly name: string;
  readonly uid: number;
}

export type GroupMembersLookupResult =
  | { readonly ok: true; readonly groupName: string; readonly members: readonly GroupMember[] }
  | { readonly ok: false; readonly groupName?: string; readonly reason: string };

type DirectoryRecord = Readonly<Record<string, readonly string[]>>;
type IndexResult<T> = ({ readonly ok: true } & T) | { readonly ok: false; readonly reason: string };

interface MacOsUserRecord {
  readonly name: string;
  readonly aliases: readonly string[];
  readonly uid: number;
  readonly primaryGid: number;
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

const LOCAL_DEFAULT_NODE = "/Local/Default";
const DirectoryRecordSchema = z.record(z.string(), z.array(z.string()));
const DirectoryRecordArraySchema = z.array(DirectoryRecordSchema);

const DYNAMIC_GROUP_NAMES: ReadonlySet<string> = new Set([
  "everyone", "authedusers", "interactusers", "netusers", "consoleusers", "localaccounts", "netaccounts",
]);
const DYNAMIC_GROUP_GIDS: ReadonlySet<number> = new Set([12, 50, 51, 52, 53, 61, 62]);
const SEARCH_POLICY_TO_ATTR: Readonly<Record<string, string>> = {
  LSPSearchPath: "LSPSearchPath",
  "dsAttrTypeStandard:LSPSearchPath": "LSPSearchPath",
  NSPSearchPath: "NSPSearchPath",
  "dsAttrTypeStandard:NSPSearchPath": "NSPSearchPath",
  CSPSearchPath: "CSPSearchPath",
  "dsAttrTypeStandard:CSPSearchPath": "CSPSearchPath",
};

function parseSignedInt(raw: string | undefined): number | null {
  if (raw === undefined || !/^-?\d+$/u.test(raw.trim())) return null;
  const parsed = Number(raw.trim());
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function readRawAttr(record: DirectoryRecord, shortName: string): readonly string[] | undefined {
  return record[`dsAttrTypeStandard:${shortName}`] ?? record[shortName];
}

function readTrimmedAttr(record: DirectoryRecord, shortName: string, upper = false): readonly string[] {
  return (readRawAttr(record, shortName) ?? [])
    .map((s) => (upper ? s.trim().toUpperCase() : s.trim()))
    .filter((s) => s.length > 0);
}

function parseSingleSignedIntAttr(
  record: DirectoryRecord,
  shortName: string,
  required: boolean,
): IndexResult<{ readonly value: number | null }> {
  const raw = readRawAttr(record, shortName);
  if (raw === undefined) {
    return required ? { ok: false, reason: `目录服务记录缺少 ${shortName}` } : { ok: true, value: null };
  }
  if (raw.length !== 1) return { ok: false, reason: `目录服务记录 ${shortName} 值数量非法` };
  const parsed = parseSignedInt(raw[0]);
  return parsed === null
    ? { ok: false, reason: `目录服务记录 ${shortName} 不是合法整数：${raw[0] ?? ""}` }
    : { ok: true, value: parsed };
}

function parseOptionalSingleUuid(record: DirectoryRecord): IndexResult<{ readonly value: string | null }> {
  const raw = readRawAttr(record, "GeneratedUID");
  if (raw === undefined) return { ok: true, value: null };
  const trimmed = raw.map((s) => s.trim().toUpperCase()).filter((s) => s.length > 0);
  if (raw.length !== 1 || trimmed.length !== 1 || trimmed[0] === undefined) {
    return { ok: false, reason: "目录服务记录 GeneratedUID 非法" };
  }
  return { ok: true, value: trimmed[0] };
}

function parseUserRecord(record: DirectoryRecord): IndexResult<{ readonly user: MacOsUserRecord }> {
  const aliases = readTrimmedAttr(record, "RecordName");
  const name = aliases[0];
  if (name === undefined) return { ok: false, reason: "目录服务用户记录缺少 RecordName" };
  const uidRes = parseSingleSignedIntAttr(record, "UniqueID", true);
  if (!uidRes.ok || uidRes.value === null) return { ok: false, reason: uidRes.ok ? "缺少 UniqueID" : uidRes.reason };
  const gidRes = parseSingleSignedIntAttr(record, "PrimaryGroupID", true);
  if (!gidRes.ok || gidRes.value === null) {
    return { ok: false, reason: gidRes.ok ? "缺少 PrimaryGroupID" : gidRes.reason };
  }
  const uuidRes = parseOptionalSingleUuid(record);
  if (!uuidRes.ok) return uuidRes;
  return { ok: true, user: { name, aliases, uid: uidRes.value, primaryGid: gidRes.value, uuid: uuidRes.value } };
}

function parseGroupRecord(record: DirectoryRecord, index: number): IndexResult<{ readonly group: MacOsGroupRecord }> {
  const aliases = readTrimmedAttr(record, "RecordName");
  const name = aliases[0];
  if (name === undefined) return { ok: false, reason: "目录服务组记录缺少 RecordName" };
  const gidRes = parseSingleSignedIntAttr(record, "PrimaryGroupID", false);
  if (!gidRes.ok) return gidRes;
  const uuidRes = parseOptionalSingleUuid(record);
  if (!uuidRes.ok) return uuidRes;
  return {
    ok: true,
    group: {
      key: uuidRes.value ?? `group#${String(index)}:${name}`,
      name,
      aliases,
      gid: gidRes.value,
      uuid: uuidRes.value,
      groupMembership: readTrimmedAttr(record, "GroupMembership"),
      groupMembers: readTrimmedAttr(record, "GroupMembers", true),
      nestedGroups: readTrimmedAttr(record, "NestedGroups", true),
      comments: readRawAttr(record, "Comment") ?? [],
    },
  };
}

function indexUsers(records: readonly DirectoryRecord[]): IndexResult<{
  readonly usersByName: ReadonlyMap<string, MacOsUserRecord>;
  readonly usersByUuid: ReadonlyMap<string, MacOsUserRecord>;
  readonly usersByPrimaryGid: ReadonlyMap<number, readonly MacOsUserRecord[]>;
}> {
  if (records.length === 0) return { ok: false, reason: "目录服务用户列表为空" };
  const usersByName = new Map<string, MacOsUserRecord>();
  const usersByUuid = new Map<string, MacOsUserRecord>();
  const usersByPrimaryGid = new Map<number, MacOsUserRecord[]>();
  for (const rawUser of records) {
    const parsed = parseUserRecord(rawUser);
    if (!parsed.ok) return parsed;
    const { user } = parsed;
    for (const alias of user.aliases) {
      if (usersByName.has(alias)) return { ok: false, reason: `目录服务存在重复用户短名：${alias}` };
      usersByName.set(alias, user);
    }
    if (user.uuid !== null) {
      if (usersByUuid.has(user.uuid)) return { ok: false, reason: `目录服务存在重复用户 UUID：${user.uuid}` };
      usersByUuid.set(user.uuid, user);
    }
    const list = usersByPrimaryGid.get(user.primaryGid) ?? [];
    list.push(user);
    usersByPrimaryGid.set(user.primaryGid, list);
  }
  return { ok: true, usersByName, usersByUuid, usersByPrimaryGid };
}

function indexGroups(
  records: readonly DirectoryRecord[],
  usersByUuid: ReadonlyMap<string, MacOsUserRecord>,
): IndexResult<{
  readonly groupsByGid: ReadonlyMap<number, readonly MacOsGroupRecord[]>;
  readonly groupsByUuid: ReadonlyMap<string, MacOsGroupRecord>;
}> {
  const groupsByGid = new Map<number, MacOsGroupRecord[]>();
  const groupsByUuid = new Map<string, MacOsGroupRecord>();
  for (const [index, rawGroup] of records.entries()) {
    const parsed = parseGroupRecord(rawGroup, index);
    if (!parsed.ok) return parsed;
    const { group } = parsed;
    if (group.gid !== null) {
      const list = groupsByGid.get(group.gid) ?? [];
      list.push(group);
      groupsByGid.set(group.gid, list);
    }
    if (group.uuid !== null) {
      if (groupsByUuid.has(group.uuid) || usersByUuid.has(group.uuid)) {
        return { ok: false, reason: `目录服务存在重复 UUID：${group.uuid}` };
      }
      groupsByUuid.set(group.uuid, group);
    }
  }
  return { ok: true, groupsByGid, groupsByUuid };
}

function parseJsonSafe<T>(raw: string, schema: z.ZodType<T>, label: string): IndexResult<{ readonly value: T }> {
  try {
    return { ok: true, value: parseJson(raw, schema) };
  } catch (err: unknown) {
    return { ok: false, reason: `无法解析目录服务 ${label}（${formatUnknownError(err)}）` };
  }
}

export function buildMacOsDirectorySnapshot(params: {
  readonly groupsJson: string;
  readonly usersJson: string;
}): IndexResult<{ readonly snapshot: MacOsDirectorySnapshot }> {
  const parsedGroups = parseJsonSafe(params.groupsJson, DirectoryRecordArraySchema, "/Groups JSON");
  if (!parsedGroups.ok) return parsedGroups;
  const parsedUsers = parseJsonSafe(params.usersJson, DirectoryRecordArraySchema, "/Users JSON");
  if (!parsedUsers.ok) return parsedUsers;
  const users = indexUsers(parsedUsers.value);
  if (!users.ok) return users;
  const groups = indexGroups(parsedGroups.value, users.usersByUuid);
  if (!groups.ok) return groups;
  return { ok: true, snapshot: { ...users, ...groups } };
}

function isSystemCalculatedGroup(group: MacOsGroupRecord): boolean {
  if (group.gid !== null && DYNAMIC_GROUP_GIDS.has(group.gid)) return true;
  if (group.aliases.some((alias) => DYNAMIC_GROUP_NAMES.has(alias.toLowerCase()))) return true;
  return group.comments.some((comment) => /calculated by system/iu.test(comment));
}

function addUserMember(membersByUid: Map<number, GroupMember>, user: MacOsUserRecord): void {
  if (!membersByUid.has(user.uid)) membersByUid.set(user.uid, { name: user.name, uid: user.uid });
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
  for (const shortName of group.groupMembership) {
    const user = snapshot.usersByName.get(shortName);
    if (user === undefined) {
      return { ok: false, groupName: rootGroupName, reason: `组成员账号 ${shortName} 无法在本地目录解析为 UID` };
    }
    addUserMember(membersByUid, user);
  }
  for (const memberUuid of group.groupMembers) {
    const user = snapshot.usersByUuid.get(memberUuid);
    if (user !== undefined) { addUserMember(membersByUid, user); continue; }
    const nested = snapshot.groupsByUuid.get(memberUuid);
    if (nested === undefined) {
      return { ok: false, groupName: rootGroupName, reason: `组成员 UUID ${memberUuid} 无法在本地目录解析` };
    }
    queue.push(nested);
  }
  for (const nestedUuid of group.nestedGroups) {
    const nested = snapshot.groupsByUuid.get(nestedUuid);
    if (nested === undefined) {
      return { ok: false, groupName: rootGroupName, reason: `嵌套组 UUID ${nestedUuid} 无法在本地目录解析` };
    }
    queue.push(nested);
  }
  return null;
}

export function resolveMacOsGroupMembers(snapshot: MacOsDirectorySnapshot, gid: number): GroupMembersLookupResult {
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

function checkOnlyLocalNodes(nodes: readonly string[], attrLabel: string): string | null {
  if (nodes.length === 0) return `目录服务 ${attrLabel} 为空`;
  const nonLocal = nodes.filter((node) => node !== LOCAL_DEFAULT_NODE);
  return nonLocal.length > 0 ? `目录服务 ${attrLabel} 包含非本地搜索节点（${nonLocal.join("、")}），无法确认独占成员` : null;
}

export function validateLocalOnlySearchPolicy(searchJson: string): string | null {
  const parsed = parseJsonSafe(searchJson, DirectoryRecordSchema, "/Search JSON");
  if (!parsed.ok) return parsed.reason;
  const activeErr = checkOnlyLocalNodes(readTrimmedAttr(parsed.value, "SearchPath"), "SearchPath");
  if (activeErr !== null) return activeErr;
  const policies = readTrimmedAttr(parsed.value, "SearchPolicy");
  if (policies.length !== 1 || policies[0] === undefined) return "目录服务 SearchPolicy 缺失或值数量非法";
  const policyAttr = SEARCH_POLICY_TO_ATTR[policies[0]];
  if (policyAttr === undefined) return `目录服务 SearchPolicy 未知：${policies[0]}`;
  return checkOnlyLocalNodes(readTrimmedAttr(parsed.value, policyAttr), policyAttr);
}
