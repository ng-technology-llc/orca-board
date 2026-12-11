import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";

export interface CommandRunResult {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly error?: Error;
}

export interface HostInspectionDeps {
  readonly platform?: NodeJS.Platform;
  readonly existsSync?: (path: string) => boolean;
  readonly readdirSync?: (path: string) => readonly string[];
  readonly readFileSync?: (path: string, encoding: "utf8") => string;
  readonly runCommand?: (command: string, args: readonly string[]) => CommandRunResult;
}

interface TcpQueueEndpoint {
  readonly local: number;
  readonly remote: number;
  readonly tx: number;
  readonly rx: number;
}

const MAX_COMMAND_BUFFER_BYTES = 16 * 1024 * 1024;
const COMMAND_TIMEOUT_MS = 5_000;
const PS_LINE_RE = /^\s*(\d+)\s+(\S+)\s+(.*)$/u;

function defaultRunCommand(command: string, args: readonly string[]): CommandRunResult {
  const result = spawnSync(command, [...args], {
    encoding: "utf8",
    maxBuffer: MAX_COMMAND_BUFFER_BYTES,
    timeout: COMMAND_TIMEOUT_MS,
  });
  return {
    status: result.status,
    stdout: typeof result.stdout === "string" ? result.stdout : "",
    stderr: typeof result.stderr === "string" ? result.stderr : "",
    ...(result.error !== undefined ? { error: result.error } : {}),
  };
}

function errorCodeOf(err: unknown): string | undefined {
  return err instanceof Error && "code" in err && typeof err.code === "string" ? err.code : undefined;
}

function isVanishedProcError(err: unknown): boolean {
  const code = errorCodeOf(err);
  return code === "ENOENT" || code === "ESRCH";
}

function isDeadProcessState(state: string): boolean {
  return state.startsWith("Z") || state.startsWith("X") || state.startsWith("x");
}

function parseLinuxStatFields(statRaw: string): { readonly state: string; readonly startTicks: number } | null {
  const closeParen = statRaw.lastIndexOf(")");
  if (closeParen < 0) return null;
  const fields = statRaw.slice(closeParen + 1).trim().split(/\s+/u);
  const state = fields[0] ?? "";
  const startTicks = Number.parseInt(fields[19] ?? "", 10);
  if (state === "" || !Number.isSafeInteger(startTicks)) return null;
  return { state, startTicks };
}

function isLinuxProcessAlive(pid: number, deps: HostInspectionDeps): boolean {
  const fileExists = deps.existsSync ?? existsSync;
  const readText = deps.readFileSync ?? readFileSync;
  const statFile = `/proc/${String(pid)}/stat`;
  if (!fileExists(statFile)) return false;
  let statRaw: string;
  try {
    statRaw = readText(statFile, "utf8");
  } catch (err: unknown) {
    if (isVanishedProcError(err)) return false;
    throw err;
  }
  const parsed = parseLinuxStatFields(statRaw);
  if (parsed === null) {
    throw new Error(`Unable to parse process state from ${statFile}`);
  }
  return !isDeadProcessState(parsed.state);
}

function isPosixProcessAlive(pid: number, deps: HostInspectionDeps): boolean {
  const runCommand = deps.runCommand ?? defaultRunCommand;
  const result = runCommand("ps", ["-o", "stat=", "-p", String(pid)]);
  if (result.error !== undefined) throw result.error;
  if (result.status === 1 && result.stdout.trim() === "" && result.stderr.trim() === "") return false;
  if (result.status !== 0) {
    throw new Error(`ps failed for pid ${String(pid)} (status ${String(result.status)}): ${result.stderr.trim()}`);
  }
  const state = result.stdout.trim().split(/\s+/u)[0] ?? "";
  if (state === "") {
    throw new Error(`Unable to parse process state from ps output for pid ${String(pid)}`);
  }
  return !isDeadProcessState(state);
}

/** True while `pid` is a live (non-zombie) process on Linux (/proc) or macOS/POSIX (ps). */
export function isProcessAlive(pid: number, deps: HostInspectionDeps = {}): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  const platform = deps.platform ?? process.platform;
  return platform === "linux" ? isLinuxProcessAlive(pid, deps) : isPosixProcessAlive(pid, deps);
}

function findLinuxProcessesByCmdline(needle: string, deps: HostInspectionDeps): string[] {
  const listDir = deps.readdirSync ?? readdirSync;
  const readText = deps.readFileSync ?? readFileSync;
  const found: string[] = [];
  for (const entry of listDir("/proc")) {
    if (!/^\d+$/u.test(entry)) continue;
    let cmdline: string;
    try {
      cmdline = readText(`/proc/${entry}/cmdline`, "utf8");
    } catch (err: unknown) {
      if (isVanishedProcError(err)) continue;
      throw err;
    }
    if (cmdline.includes(needle)) found.push(`${entry} ${cmdline.split("\0").join(" ").trim()}`);
  }
  return found;
}

function findPosixProcessesByCmdline(needle: string, deps: HostInspectionDeps): string[] {
  const runCommand = deps.runCommand ?? defaultRunCommand;
  const result = runCommand("ps", ["-ww", "-axo", "pid=,stat=,args="]);
  if (result.error !== undefined) throw result.error;
  if (result.status !== 0) {
    throw new Error(`ps failed while listing processes (status ${String(result.status)}): ${result.stderr.trim()}`);
  }
  const found: string[] = [];
  for (const line of result.stdout.split(/\r?\n/u)) {
    const match = PS_LINE_RE.exec(line);
    if (match === null) continue;
    const pid = match[1] ?? "";
    const state = match[2] ?? "";
    const args = (match[3] ?? "").trim();
    if (isDeadProcessState(state)) continue;
    if (args.includes(needle)) found.push(`${pid} ${args}`);
  }
  return found;
}

/** Live processes whose command line contains `needle`, formatted as `<pid> <cmdline>`. */
export function findRunningProcessesByCmdline(needle: string, deps: HostInspectionDeps = {}): string[] {
  const platform = deps.platform ?? process.platform;
  return platform === "linux"
    ? findLinuxProcessesByCmdline(needle, deps)
    : findPosixProcessesByCmdline(needle, deps);
}

/**
 * Reads `/proc/<pid>/stat` start time ticks on Linux; returns `null` on non-Linux hosts where
 * `/proc` jiffies start time ticks do not exist (matching `REMOTE_LOCATE_PY` and `process-tree.ts`).
 */
export function readLinuxProcessStartTicks(pid: number, deps: HostInspectionDeps = {}): number | null {
  const platform = deps.platform ?? process.platform;
  if (platform !== "linux") return null;
  const readText = deps.readFileSync ?? readFileSync;
  const statRaw = readText(`/proc/${String(pid)}/stat`, "utf8");
  const parsed = parseLinuxStatFields(statRaw);
  if (parsed === null) {
    throw new Error(`Unable to parse start ticks from /proc/${String(pid)}/stat`);
  }
  return parsed.startTicks;
}

function parseHexPort(address: string | undefined): number {
  return Number.parseInt(address?.split(":").pop() ?? "", 16);
}

function parseDecimalPort(endpoint: string): number {
  const colonIdx = endpoint.lastIndexOf(":");
  if (colonIdx < 0) return Number.NaN;
  return Number.parseInt(endpoint.slice(colonIdx + 1), 10);
}

function parseLinuxProcNetTcpEndpoints(deps: HostInspectionDeps): TcpQueueEndpoint[] {
  const fileExists = deps.existsSync ?? existsSync;
  const readText = deps.readFileSync ?? readFileSync;
  return ["/proc/net/tcp", "/proc/net/tcp6"]
    .filter((file) => fileExists(file))
    .flatMap((file) => readText(file, "utf8").split("\n").slice(1))
    .map((line) => {
      const fields = line.trim().split(/\s+/u);
      const [tx = 0, rx = 0] = (fields[4] ?? "").split(":").map((hex) => Number.parseInt(hex, 16));
      return { local: parseHexPort(fields[1]), remote: parseHexPort(fields[2]), tx, rx };
    });
}

function parseLsofTcpFieldOutput(stdout: string): TcpQueueEndpoint[] {
  const endpoints: TcpQueueEndpoint[] = [];
  let local = Number.NaN;
  let remote = Number.NaN;
  let rx = Number.NaN;
  let tx = Number.NaN;
  const flush = (): void => {
    if (
      Number.isSafeInteger(local) &&
      Number.isSafeInteger(remote) &&
      Number.isSafeInteger(rx) &&
      Number.isSafeInteger(tx)
    ) {
      endpoints.push({ local, remote, tx, rx });
    }
    local = Number.NaN;
    remote = Number.NaN;
    rx = Number.NaN;
    tx = Number.NaN;
  };
  for (const line of stdout.split(/\r?\n/u)) {
    if (line.startsWith("p") || line.startsWith("f")) {
      flush();
    } else if (line.startsWith("n")) {
      const arrowIdx = line.indexOf("->");
      if (arrowIdx > 1) {
        local = parseDecimalPort(line.slice(1, arrowIdx));
        remote = parseDecimalPort(line.slice(arrowIdx + 2));
      }
    } else if (line.startsWith("TQR=")) {
      rx = Number.parseInt(line.slice(4), 10);
    } else if (line.startsWith("TQS=")) {
      tx = Number.parseInt(line.slice(4), 10);
    }
  }
  flush();
  return endpoints;
}

function readPosixTcpEndpoints(serverPort: number, deps: HostInspectionDeps): TcpQueueEndpoint[] {
  const runCommand = deps.runCommand ?? defaultRunCommand;
  const result = runCommand("lsof", ["-nP", "-F", "nT", `-iTCP:${String(serverPort)}`]);
  if (result.error !== undefined) throw result.error;
  if (result.status === 1 && result.stdout.trim() === "" && result.stderr.trim() === "") return [];
  if (result.status !== 0) {
    throw new Error(`lsof failed for TCP port ${String(serverPort)} (status ${String(result.status)}): ${result.stderr.trim()}`);
  }
  return parseLsofTcpFieldOutput(result.stdout);
}

/**
 * Bytes the kernel holds for one loopback TCP connection right now: the server end's unsent queue
 * (`tx` / `TQS`) plus the client end's unread queue (`rx` / `TQR`).
 *
 * Linux reads `/proc/net/tcp` and `/proc/net/tcp6`; macOS queries `lsof -nP -F nT -iTCP:<serverPort>`
 * because macOS restricts `netstat` TCP PCB sysctl listing for non-Apple binaries such as Node.js.
 */
export function measureLoopbackTcpQueuedBytes(
  clientPort: number,
  serverPort: number,
  deps: HostInspectionDeps = {},
): number {
  const platform = deps.platform ?? process.platform;
  const rows = platform === "linux"
    ? parseLinuxProcNetTcpEndpoints(deps)
    : readPosixTcpEndpoints(serverPort, deps);
  const serverEnd = rows.filter((r) => r.local === serverPort && r.remote === clientPort);
  const clientEnd = rows.filter((r) => r.local === clientPort && r.remote === serverPort);
  if (serverEnd.length !== 1 || clientEnd.length !== 1) {
    const source = platform === "linux" ? "/proc/net/tcp" : `lsof -iTCP:${String(serverPort)}`;
    throw new Error(
      `127.0.0.1:${String(clientPort)} <-> :${String(serverPort)} not found once per end in ${source} (serverEnd=${String(serverEnd.length)}, clientEnd=${String(clientEnd.length)})`,
    );
  }
  return serverEnd.reduce((sum, r) => sum + r.tx, 0) + clientEnd.reduce((sum, r) => sum + r.rx, 0);
}
