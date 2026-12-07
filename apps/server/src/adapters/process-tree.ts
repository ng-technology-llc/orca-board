import { execFile } from "node:child_process";
import { readdir, readFile, readlink, stat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";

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

export interface ProcessNodeInfo {
  readonly pid: number;
  readonly ppid: number;
  readonly startTimeTicks: number | null;
}

export interface LocalProcessProbe {
  listProcesses(): Promise<readonly ProcessNodeInfo[]>;
  listOpenFiles(pid: number): Promise<readonly string[]>;
  readFileText(filePath: string): Promise<string | null>;
  fileExists(filePath: string): Promise<boolean>;
  listDirEntries(dirPath: string): Promise<readonly string[]>;
}

/**
 * Parses Linux `/proc/<pid>/stat` safely even when `comm` inside parentheses
 * contains spaces or nested parentheses (uses lastIndexOf `)`).
 */
export interface LocalProcessStatus {
  readonly alive: boolean;
  readonly comm: string | null;
  readonly argv: readonly string[];
}

function parseLinuxProcStatWithState(raw: string): {
  readonly pid: number;
  readonly ppid: number;
  readonly comm: string;
  readonly state: string;
  readonly startTimeTicks: number;
} | null {
  const openParen = raw.indexOf("(");
  const closeParen = raw.lastIndexOf(")");
  if (openParen < 0 || closeParen <= openParen) {
    return null;
  }
  const pid = Number.parseInt(raw.slice(0, openParen).trim(), 10);
  const comm = raw.slice(openParen + 1, closeParen);
  const rest = raw.slice(closeParen + 1).trim().split(/\s+/u);
  const state = rest[0] ?? "";
  const ppid = Number.parseInt(rest[1] ?? "", 10);
  const startTimeTicks = Number.parseInt(rest[19] ?? "", 10);
  if (
    state.length === 0 ||
    !Number.isSafeInteger(pid) ||
    !Number.isSafeInteger(ppid) ||
    !Number.isSafeInteger(startTimeTicks)
  ) {
    return null;
  }
  return { pid, ppid, comm, state, startTimeTicks };
}

function parseLinuxProcStat(
  raw: string,
): { readonly pid: number; readonly ppid: number; readonly startTimeTicks: number } | null {
  const full = parseLinuxProcStatWithState(raw);
  if (full === null || full.state === "Z" || full.state === "X" || full.state === "x") {
    return null;
  }
  return { pid: full.pid, ppid: full.ppid, startTimeTicks: full.startTimeTicks };
}

function buildProcessIndex(allProcesses: readonly ProcessNodeInfo[]): {
  readonly byPid: ReadonlyMap<number, ProcessNodeInfo>;
  readonly childrenByPpid: ReadonlyMap<number, readonly ProcessNodeInfo[]>;
} {
  const byPid = new Map<number, ProcessNodeInfo>();
  const childrenByPpid = new Map<number, ProcessNodeInfo[]>();
  for (const proc of allProcesses) {
    byPid.set(proc.pid, proc);
    const list = childrenByPpid.get(proc.ppid);
    if (list === undefined) {
      childrenByPpid.set(proc.ppid, [proc]);
    } else {
      list.push(proc);
    }
  }
  for (const children of childrenByPpid.values()) {
    children.sort((a, b) => a.pid - b.pid);
  }
  return { byPid, childrenByPpid };
}

function bfsFromStartPid(
  startPid: number,
  byPid: ReadonlyMap<number, ProcessNodeInfo>,
  childrenByPpid: ReadonlyMap<number, readonly ProcessNodeInfo[]>,
  visited: Set<number>,
  ordered: ProcessNodeInfo[],
): void {
  const queue: number[] = [startPid];
  while (queue.length > 0) {
    const currentPid = queue.shift();
    if (currentPid === undefined || visited.has(currentPid)) continue;
    visited.add(currentPid);
    const node = byPid.get(currentPid);
    if (node !== undefined) ordered.push(node);
    const children = childrenByPpid.get(currentPid) ?? [];
    for (const child of children) {
      if (!visited.has(child.pid)) queue.push(child.pid);
    }
  }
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
    const { stdout } = await execFileAsync("ps", ["-o", "state=,comm=", "-p", String(pid)], {
      timeout: 2000,
      maxBuffer: 64 * 1024,
    });
    const line = stdout.trim();
    if (line.length === 0) return { alive: false, comm: null, argv: [] };
    const [state = "", comm = ""] = line.split(/\s+/u);
    const commOrNull = comm.length > 0 ? comm : null;
    if (state.startsWith("Z")) return { alive: false, comm: commOrNull, argv: [] };
    return { alive: true, comm: commOrNull, argv: commOrNull !== null ? [commOrNull] : [] };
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
