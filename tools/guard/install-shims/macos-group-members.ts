import { spawn } from "node:child_process";
import { formatUnknownError } from "../../quality/check-shared.ts";
import {
  buildMacOsDirectorySnapshot,
  resolveMacOsGroupMembers,
  validateLocalOnlySearchPolicy,
  type GroupMember,
  type GroupMembersLookupResult,
  type MacOsDirectorySnapshot,
} from "./macos-directory-snapshot.ts";

export {
  buildMacOsDirectorySnapshot,
  resolveMacOsGroupMembers,
  validateLocalOnlySearchPolicy,
  type GroupMember,
  type GroupMembersLookupResult,
  type MacOsDirectorySnapshot,
};

interface DsJsonResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut?: boolean;
}

export type RunDsclJsonFn = (args: readonly string[]) => Promise<DsJsonResult>;

const DSCL_BIN = "/usr/bin/dscl";
const PLUTIL_BIN = "/usr/bin/plutil";
const DEFAULT_DIRECTORY_CMD_TIMEOUT_MS = 5_000;

const SEARCH_DSCL_ARGS: readonly string[] = [
  "-plist", "/Search", "-read", "/",
  "SearchPolicy", "SearchPath", "CSPSearchPath", "NSPSearchPath", "LSPSearchPath",
];
const GROUP_DSCL_ARGS: readonly string[] = [
  "-plist", ".", "-readall", "/Groups",
  "PrimaryGroupID", "RecordName", "GeneratedUID",
  "GroupMembership", "GroupMembers", "NestedGroups", "Comment",
];
const USER_DSCL_ARGS: readonly string[] = [
  "-plist", ".", "-readall", "/Users", "RecordName", "UniqueID", "PrimaryGroupID", "GeneratedUID",
];

function runSystemCommandWithTimeout(params: {
  readonly bin: string;
  readonly args: readonly string[];
  readonly input?: string;
  readonly timeoutMs: number;
}): Promise<DsJsonResult> {
  return new Promise((resolvePromise) => {
    const child = spawn(params.bin, params.args, {
      cwd: "/",
      env: { PATH: "/usr/bin:/bin" },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    let settled = false;
    const finish = (res: DsJsonResult): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise(res);
    };
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish({ exitCode: 124, stdout: "", stderr: `命令超时（>${String(params.timeoutMs)}ms）`, timedOut: true });
    }, params.timeoutMs);
    child.stdout.on("data", (c: Buffer) => stdoutChunks.push(c));
    child.stderr.on("data", (c: Buffer) => stderrChunks.push(c));
    child.stdin.on("error", () => undefined);
    child.on("error", (err: unknown) => {
      finish({ exitCode: 1, stdout: "", stderr: formatUnknownError(err) });
    });
    child.on("close", (code) => {
      finish({
        exitCode: code ?? 1,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
      });
    });
    if (params.input !== undefined) child.stdin.write(params.input, "utf8");
    child.stdin.end();
  });
}

async function defaultRunDsclJson(args: readonly string[]): Promise<DsJsonResult> {
  const dsclRes = await runSystemCommandWithTimeout({
    bin: DSCL_BIN,
    args,
    timeoutMs: DEFAULT_DIRECTORY_CMD_TIMEOUT_MS,
  });
  if (dsclRes.timedOut === true || dsclRes.exitCode !== 0) return dsclRes;
  return runSystemCommandWithTimeout({
    bin: PLUTIL_BIN,
    args: ["-convert", "json", "-o", "-", "-"],
    input: dsclRes.stdout,
    timeoutMs: DEFAULT_DIRECTORY_CMD_TIMEOUT_MS,
  });
}

function makeAlwaysFailLookup(reason: string): (gid: number) => GroupMembersLookupResult {
  return (): GroupMembersLookupResult => ({ ok: false, reason });
}

export async function loadMacOsGroupMembersLookup(
  runDsclJson: RunDsclJsonFn = defaultRunDsclJson,
): Promise<(gid: number) => GroupMembersLookupResult> {
  const [searchRes, groupsRes, usersRes] = await Promise.all([
    runDsclJson(SEARCH_DSCL_ARGS),
    runDsclJson(GROUP_DSCL_ARGS),
    runDsclJson(USER_DSCL_ARGS),
  ]);
  if (searchRes.timedOut === true || groupsRes.timedOut === true || usersRes.timedOut === true) {
    return makeAlwaysFailLookup("读取目录服务超时");
  }
  if (searchRes.exitCode !== 0) {
    return makeAlwaysFailLookup(`读取目录服务搜索路径失败（exit=${String(searchRes.exitCode)}）`);
  }
  const searchErr = validateLocalOnlySearchPolicy(searchRes.stdout);
  if (searchErr !== null) return makeAlwaysFailLookup(searchErr);
  if (groupsRes.exitCode !== 0 || usersRes.exitCode !== 0) {
    return makeAlwaysFailLookup("读取本地目录服务用户或组记录失败");
  }
  const built = buildMacOsDirectorySnapshot({ groupsJson: groupsRes.stdout, usersJson: usersRes.stdout });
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
