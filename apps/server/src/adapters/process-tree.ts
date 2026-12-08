import { execFile } from "node:child_process";
import { readdir, readFile, readlink, stat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import {
  bfsFromStartPid,
  buildProcessIndex,
  parseLinuxProcStat,
  parseLinuxProcStatWithState,
  parsePosixPsOutput,
  type LocalProcessStatus,
  type ProcessNodeInfo,
} from "./remote-process-check.ts";

export type { LocalProcessStatus, ProcessNodeInfo };

const execFileAsync = promisify(execFile);

const EXPECTED_PROC_FS_CODES: ReadonlySet<string> = new Set([
  "ENOENT",
  "EACCES",
  "EPERM",
  "ESRCH",
  "ENOTDIR",
  "EINVAL",
]);

function isExpectedFsAccessError(err: unknown): boolean {
  return (
    err instanceof Error &&
    "code" in err &&
    typeof err.code === "string" &&
    EXPECTED_PROC_FS_CODES.has(err.code)
  );
}

export interface LocalProcessProbe {
  listProcesses(): Promise<readonly ProcessNodeInfo[]>;
  listOpenFiles(pid: number): Promise<readonly string[]>;
  readFileText(filePath: string): Promise<string | null>;
  fileExists(filePath: string): Promise<boolean>;
  listDirEntries(dirPath: string): Promise<readonly string[]>;
}

/**
 * Returns BFS-ordered PIDs rooted at `rootPid` (shallowest first so nested
 * child processes come after the primary agent process), falling back to
 * `foregroundPid` only if it was not reachable from `rootPid`.
 */
export function collectDescendantProcessNodes(
  allProcesses: readonly ProcessNodeInfo[],
  rootPid: number | null,
  foregroundPid: number | null,
): readonly ProcessNodeInfo[] {
  const { byPid, childrenByPpid } = buildProcessIndex(allProcesses);
  const visited = new Set<number>();
  const ordered: ProcessNodeInfo[] = [];
  if (rootPid !== null && rootPid > 0) {
    bfsFromStartPid(rootPid, byPid, childrenByPpid, visited, ordered);
  }
  if (foregroundPid !== null && foregroundPid > 0 && !visited.has(foregroundPid)) {
    bfsFromStartPid(foregroundPid, byPid, childrenByPpid, visited, ordered);
  }
  return ordered;
}

async function listLinuxProcProcesses(): Promise<readonly ProcessNodeInfo[]> {
  const entries = await readdir("/proc");
  const numericPids = entries.filter((name) => /^\d+$/u.test(name));
  const results = await Promise.all(
    numericPids.map(async (pidStr): Promise<ProcessNodeInfo | null> => {
      try {
        const text = await readFile(join("/proc", pidStr, "stat"), "utf8");
        return parseLinuxProcStat(text);
      } catch (err: unknown) {
        if (isExpectedFsAccessError(err)) return null;
        throw err;
      }
    }),
  );
  return results.filter((item): item is ProcessNodeInfo => item !== null);
}

async function listPsProcesses(): Promise<readonly ProcessNodeInfo[]> {
  const { stdout } = await execFileAsync("ps", ["-eo", "pid=,ppid="], {
    timeout: 3000,
    maxBuffer: 1024 * 1024,
  });
  const out: ProcessNodeInfo[] = [];
  for (const line of stdout.split(/\r?\n/u)) {
    const parts = line.trim().split(/\s+/u);
    if (parts.length < 2) continue;
    const pid = Number.parseInt(parts[0] ?? "", 10);
    const ppid = Number.parseInt(parts[1] ?? "", 10);
    if (Number.isSafeInteger(pid) && Number.isSafeInteger(ppid)) {
      out.push({ pid, ppid, startTimeTicks: null });
    }
  }
  return out;
}

async function listLinuxOpenFiles(pid: number): Promise<readonly string[]> {
  const fdDir = join("/proc", String(pid), "fd");
  let entries: string[];
  try {
    entries = await readdir(fdDir);
  } catch (err: unknown) {
    if (isExpectedFsAccessError(err)) return [];
    throw err;
  }
  const paths = await Promise.all(
    entries.map(async (fd): Promise<string | null> => {
      try {
        return await readlink(join(fdDir, fd));
      } catch (err: unknown) {
        if (isExpectedFsAccessError(err)) return null;
        throw err;
      }
    }),
  );
  return paths.filter((p): p is string => p !== null);
}

async function listLsofOpenFiles(pid: number): Promise<readonly string[]> {
  try {
    const { stdout } = await execFileAsync("lsof", ["-Fn", "-p", String(pid)], {
      timeout: 3000,
      maxBuffer: 1024 * 1024,
    });
    return stdout
      .split(/\r?\n/u)
      .filter((line) => line.startsWith("n"))
      .map((line) => line.slice(1));
  } catch (err: unknown) {
    if (err instanceof Error && "code" in err && err.code === 1) {
      return [];
    }
    throw err;
  }
}

async function readLinuxCmdline(pid: number): Promise<readonly string[]> {
  try {
    const raw = await readFile(join("/proc", String(pid), "cmdline"), "utf8");
    return raw.split("\0").filter((part) => part.length > 0);
  } catch (err: unknown) {
    if (isExpectedFsAccessError(err)) return [];
    throw err;
  }
}

async function inspectLinuxLocalProcess(pid: number): Promise<LocalProcessStatus> {
  try {
    const statRaw = await readFile(join("/proc", String(pid), "stat"), "utf8");
    const parsed = parseLinuxProcStatWithState(statRaw);
    if (parsed === null || parsed.state === "Z" || parsed.state === "X" || parsed.state === "x") {
      return { alive: false, comm: parsed?.comm ?? null, argv: [] };
    }
    const argv = await readLinuxCmdline(pid);
    return { alive: true, comm: parsed.comm, argv };
  } catch (err: unknown) {
    if (isExpectedFsAccessError(err)) return { alive: false, comm: null, argv: [] };
    throw err;
  }
}

async function inspectPosixLocalProcess(pid: number): Promise<LocalProcessStatus> {
  try {
    process.kill(pid, 0);
  } catch (err: unknown) {
    if (err instanceof Error && "code" in err && err.code === "ESRCH") {
      return { alive: false, comm: null, argv: [] };
    }
    if (!(err instanceof Error && "code" in err && err.code === "EPERM")) throw err;
  }
  try {
    const [scRes, argsRes] = await Promise.all([
      execFileAsync("ps", ["-o", "state=,comm=", "-p", String(pid)], {
        timeout: 2000,
        maxBuffer: 64 * 1024,
      }),
      execFileAsync("ps", ["-o", "args=", "-p", String(pid)], {
        timeout: 2000,
        maxBuffer: 64 * 1024,
      }),
    ]);
    return parsePosixPsOutput(scRes.stdout, argsRes.stdout);
  } catch (err: unknown) {
    if (err instanceof Error && "code" in err && err.code === 1) {
      return { alive: false, comm: null, argv: [] };
    }
    throw err;
  }
}

export async function inspectLocalProcess(pid: number): Promise<LocalProcessStatus> {
  if (!Number.isSafeInteger(pid) || pid <= 0) {
    return { alive: false, comm: null, argv: [] };
  }
  return process.platform === "linux"
    ? inspectLinuxLocalProcess(pid)
    : inspectPosixLocalProcess(pid);
}

export function createLocalProcessProbe(): LocalProcessProbe {
  const isLinux = process.platform === "linux";
  return {
    listProcesses(): Promise<readonly ProcessNodeInfo[]> {
      return isLinux ? listLinuxProcProcesses() : listPsProcesses();
    },
    listOpenFiles(pid: number): Promise<readonly string[]> {
      return isLinux ? listLinuxOpenFiles(pid) : listLsofOpenFiles(pid);
    },
    async readFileText(filePath: string): Promise<string | null> {
      try {
        return await readFile(filePath, "utf8");
      } catch (err: unknown) {
        if (isExpectedFsAccessError(err)) return null;
        throw err;
      }
    },
    async fileExists(filePath: string): Promise<boolean> {
      try {
        await stat(filePath);
        return true;
      } catch (err: unknown) {
        if (isExpectedFsAccessError(err)) return false;
        throw err;
      }
    },
    async listDirEntries(dirPath: string): Promise<readonly string[]> {
      try {
        return await readdir(dirPath);
      } catch (err: unknown) {
        if (isExpectedFsAccessError(err)) return [];
        throw err;
      }
    },
  };
}

export interface OwnerSideTcpProbeParams {
  readonly aiUser: string;
  readonly host: string;
  readonly port: number;
  readonly timeoutMs: number;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

export interface OwnerSideTcpProbeResult {
  readonly blocked: boolean;
  readonly code: string;
}

export type OwnerSideTcpProbeFn = (
  params: OwnerSideTcpProbeParams,
) => Promise<OwnerSideTcpProbeResult>;

const SAFE_AI_USER_RE = /^[a-z_][a-z0-9_-]{0,31}$/u;
const SAFE_PROBE_IP_RE = /^[0-9a-fA-F:.]+$/u;
const FAST_REJECT_STDERR_RE =
  /connection refused|permission denied|operation not permitted|network is unreachable|no route to host|connection reset/iu;

function readExecErrorField(err: unknown, key: "stderr" | "signal" | "killed"): unknown {
  return typeof err === "object" && err !== null && key in err ? Reflect.get(err, key) : undefined;
}

/**
 * Probes whether a local AI account can reach `host:port` by running `/bin/bash`
 * directly via `sudo -n -u <aiUser> env -i /bin/bash --noprofile --norc -c`,
 * bypassing mutable `node` or `herdr-core` binaries in the AI account home.
 * Resolves `sudo` via `PATH` and fails closed on connect, timeout, or sudo errors.
 */
export async function runOwnerSudoTcpProbe(
  params: OwnerSideTcpProbeParams,
): Promise<OwnerSideTcpProbeResult> {
  if (
    !SAFE_AI_USER_RE.test(params.aiUser) ||
    !SAFE_PROBE_IP_RE.test(params.host) ||
    !Number.isInteger(params.port) ||
    params.port < 1 ||
    params.port > 65535
  ) {
    return { blocked: false, code: "invalid_probe_target" };
  }
  const script = `exec 3<>/dev/tcp/${params.host}/${String(params.port)}`;
  try {
    await execFileAsync(
      "sudo",
      ["-n", "-u", params.aiUser, "env", "-i", "/bin/bash", "--noprofile", "--norc", "-c", script],
      {
        timeout: params.timeoutMs,
        maxBuffer: 64 * 1024,
        env: { ...process.env, ...(params.env ?? {}) },
      },
    );
    return { blocked: false, code: "connected" };
  } catch (err: unknown) {
    const killed = readExecErrorField(err, "killed") === true;
    const signal = readExecErrorField(err, "signal");
    if (killed || (typeof signal === "string" && signal.length > 0)) {
      return { blocked: false, code: "timeout" };
    }
    const stderrRaw = readExecErrorField(err, "stderr");
    const stderr = typeof stderrRaw === "string" ? stderrRaw : "";
    if (/sudo:/iu.test(stderr)) {
      return { blocked: false, code: "sudo_failed" };
    }
    if (FAST_REJECT_STDERR_RE.test(stderr)) {
      return { blocked: true, code: "fast_rejected" };
    }
    return { blocked: false, code: "probe_unverified" };
  }
}
