import { lstatSync, readdirSync, readFileSync, readlinkSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";

type AbstractSocketKind = "stream" | "dgram";

export interface AbstractUnixSocketEntry {
  readonly name: string;
  readonly inode: string;
  readonly listening: boolean;
  readonly socketKind: AbstractSocketKind;
}

export interface AbstractSocketTarget {
  readonly name: string;
  readonly kind: AbstractSocketKind;
}

export type AbstractSocketDiscoveryResult =
  | { readonly ok: true; readonly sockets: readonly AbstractSocketTarget[] }
  | { readonly ok: false; readonly code: "proc_net_unix_unreadable" | "proc_dir_unreadable" };

export interface HostProbeTarget {
  readonly host: string;
  readonly port: number;
}

export interface PublicTmpHygieneResult {
  readonly ok: boolean;
  readonly code: string;
  readonly exposedCount: number;
}

type StatEntryOutcome =
  | { readonly kind: "ok"; readonly mode: number; readonly uid: number }
  | { readonly kind: "missing" }
  | { readonly kind: "error"; readonly code: string };

export interface OwnerHostInspectorDeps {
  readonly readTextFile?: (filePath: string) => string | null;
  readonly readDirNames?: (dirPath: string) => readonly string[] | null;
  readonly readLinkTarget?: (linkPath: string) => string | null;
  readonly statModeAndUid?: (filePath: string) => { readonly mode: number; readonly uid: number } | null;
  readonly statEntryOutcome?: (filePath: string) => StatEntryOutcome;
  readonly publicTmpDirs?: readonly string[];
  readonly getOwnerUid?: () => number | null;
  readonly getNetworkInterfaces?: typeof networkInterfaces;
}

const MAX_ABSTRACT_SOCKETS = 32;
const MAX_PRIVATE_TARGETS = 4;
const X11_ABSTRACT_PREFIX = "@/tmp/.X11-unix/X";
const DEFAULT_PUBLIC_TMP_DIRS: readonly string[] = ["/tmp", "/dev/shm"];

function defaultReadTextFile(filePath: string): string | null {
  try {
    return readFileSync(filePath, "utf8");
  } catch (err: unknown) {
    if (err instanceof Error) return null;
    throw err;
  }
}

function defaultReadDirNames(dirPath: string): readonly string[] | null {
  try {
    return readdirSync(dirPath);
  } catch (err: unknown) {
    if (err instanceof Error) return null;
    throw err;
  }
}

function defaultReadLinkTarget(linkPath: string): string | null {
  try {
    return readlinkSync(linkPath);
  } catch (err: unknown) {
    if (err instanceof Error) return null;
    throw err;
  }
}

function defaultStatEntryOutcome(filePath: string): StatEntryOutcome {
  try {
    const st = lstatSync(filePath);
    return { kind: "ok", mode: st.mode, uid: st.uid };
  } catch (err: unknown) {
    if (err instanceof Error) {
      const code = "code" in err && typeof err.code === "string" ? err.code : "unknown";
      return code === "ENOENT" ? { kind: "missing" } : { kind: "error", code };
    }
    throw err;
  }
}

function resolveStatOutcomeFn(
  deps?: OwnerHostInspectorDeps,
): (filePath: string) => StatEntryOutcome {
  if (deps?.statEntryOutcome !== undefined) return deps.statEntryOutcome;
  if (deps?.statModeAndUid !== undefined) {
    const legacy = deps.statModeAndUid;
    return (filePath) => {
      const st = legacy(filePath);
      return st !== null ? { kind: "ok", mode: st.mode, uid: st.uid } : { kind: "error", code: "stat_failed" };
    };
  }
  return defaultStatEntryOutcome;
}

function resolveOwnerUid(deps?: OwnerHostInspectorDeps): number | null {
  if (deps?.getOwnerUid !== undefined) return deps.getOwnerUid();
  return typeof process.getuid === "function" ? process.getuid() : null;
}

export function parseProcNetUnixAbstractSockets(
  content: string,
): readonly AbstractUnixSocketEntry[] {
  const results: AbstractUnixSocketEntry[] = [];
  const lines = content.split(/\r?\n/u);
  for (let i = 1; i < lines.length; i += 1) {
    const trimmed = (lines[i] ?? "").trim();
    if (trimmed.length === 0) continue;
    const cols = trimmed.split(/\s+/u);
    const flagsHex = cols[3];
    const typeHex = cols[4];
    const stateHex = cols[5];
    const inode = cols[6];
    const rawPath = cols.slice(7).join(" ");
    if (flagsHex === undefined || typeHex === undefined || stateHex === undefined || inode === undefined) continue;
    if (!rawPath.startsWith("@") || rawPath.length <= 1) continue;
    const socketKind: AbstractSocketKind = typeHex === "0002" ? "dgram" : "stream";
    const flags = Number.parseInt(flagsHex, 16);
    const listening =
      socketKind === "dgram" ||
      (Number.isFinite(flags) && (flags & 0x10000) !== 0) ||
      stateHex === "01";
    results.push({ name: rawPath, inode, listening, socketKind });
  }
  return results;
}

function addPidSocketInodes(params: {
  readonly procPath: string;
  readonly readDir: (dirPath: string) => readonly string[] | null;
  readonly readLink: (linkPath: string) => string | null;
  readonly inodes: Set<string>;
}): void {
  const fdNames = params.readDir(join(params.procPath, "fd"));
  if (fdNames === null) return;
  for (const fd of fdNames) {
    const target = params.readLink(join(params.procPath, "fd", fd));
    const match = target !== null ? /^socket:\[(\d+)\]$/u.exec(target) : null;
    if (match?.[1] !== undefined) params.inodes.add(match[1]);
  }
}

function collectOwnerSocketInodes(
  ownerUid: number | null,
  readDir: (dirPath: string) => readonly string[] | null,
  readLink: (linkPath: string) => string | null,
  statOutcome: (filePath: string) => StatEntryOutcome,
): ReadonlySet<string> | null {
  const procEntries = readDir("/proc");
  if (procEntries === null) return null;
  const inodes = new Set<string>();
  for (const entry of procEntries) {
    if (!/^\d+$/u.test(entry)) continue;
    const procPath = join("/proc", entry);
    const st = statOutcome(procPath);
    if (ownerUid !== null && (st.kind !== "ok" || st.uid !== ownerUid)) continue;
    addPidSocketInodes({ procPath, readDir, readLink, inodes });
  }
  return inodes;
}

export function discoverOwnerAndX11AbstractSockets(
  deps?: OwnerHostInspectorDeps,
): AbstractSocketDiscoveryResult {
  const readText = deps?.readTextFile ?? defaultReadTextFile;
  const readDir = deps?.readDirNames ?? defaultReadDirNames;
  const readLink = deps?.readLinkTarget ?? defaultReadLinkTarget;
  const statOutcome = resolveStatOutcomeFn(deps);
  const rawUnix = readText("/proc/net/unix");
  if (rawUnix === null) return { ok: false, code: "proc_net_unix_unreadable" };
  const ownerInodes = collectOwnerSocketInodes(resolveOwnerUid(deps), readDir, readLink, statOutcome);
  if (ownerInodes === null) return { ok: false, code: "proc_dir_unreadable" };
  const entries = parseProcNetUnixAbstractSockets(rawUnix);
  const discovered: AbstractSocketTarget[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const relevant = entry.listening && (entry.name.startsWith(X11_ABSTRACT_PREFIX) || ownerInodes.has(entry.inode));
    const dedupKey = `${entry.socketKind}:${entry.name}`;
    if (!relevant || seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    discovered.push({ name: entry.name, kind: entry.socketKind });
    if (discovered.length >= MAX_ABSTRACT_SOCKETS) break;
  }
  return { ok: true, sockets: discovered };
}

function inspectDirOrcaEntries(params: {
  readonly dir: string;
  readonly ownerUid: number | null;
  readonly readDir: (dirPath: string) => readonly string[] | null;
  readonly statOutcome: (filePath: string) => StatEntryOutcome;
}): { readonly ok: true; readonly exposed: number } | { readonly ok: false; readonly code: string } {
  const names = params.readDir(params.dir);
  if (names === null) return { ok: false, code: "public_tmp_unreadable" };
  let exposed = 0;
  for (const name of names) {
    if (!name.startsWith("orca-")) continue;
    const st = params.statOutcome(join(params.dir, name));
    if (st.kind === "missing") continue;
    if (st.kind === "error") return { ok: false, code: "public_tmp_stat_failed" };
    if (params.ownerUid !== null && st.uid !== params.ownerUid) continue;
    if ((st.mode & 0o077) !== 0) exposed += 1;
  }
  return { ok: true, exposed };
}

export function inspectPublicTmpHygiene(
  deps?: OwnerHostInspectorDeps,
): PublicTmpHygieneResult {
  const readDir = deps?.readDirNames ?? defaultReadDirNames;
  const statOutcome = resolveStatOutcomeFn(deps);
  const ownerUid = resolveOwnerUid(deps);
  const dirs = deps?.publicTmpDirs ?? DEFAULT_PUBLIC_TMP_DIRS;
  let exposedCount = 0;
  for (const dir of dirs) {
    const res = inspectDirOrcaEntries({ dir, ownerUid, readDir, statOutcome });
    if (!res.ok) return { ok: false, code: res.code, exposedCount: 0 };
    exposedCount += res.exposed;
  }
  return exposedCount === 0
    ? { ok: true, code: "no_exposed_orca_tmp", exposedCount: 0 }
    : { ok: false, code: "exposed_public_tmp_entries", exposedCount };
}

function isPrivateOrLinkLocalIpv4(ip: string): boolean {
  const parts = ip.split(".");
  if (parts.length !== 4) return false;
  const nums = parts.map((p) => (/^\d{1,3}$/u.test(p) ? Number.parseInt(p, 10) : -1));
  const [a, b, c, d] = nums;
  if (a === undefined || b === undefined || c === undefined || d === undefined) return false;
  if (a < 0 || a > 255 || b < 0 || b > 255 || c < 0 || c > 255 || d < 0 || d > 255) return false;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return a === 169 && b === 254;
}

export function collectPrivateNonLoopbackIpv4Addresses(
  getIfaces: typeof networkInterfaces = networkInterfaces,
): readonly string[] {
  const addrs: string[] = [];
  const seen = new Set<string>();
  for (const entries of Object.values(getIfaces())) {
    if (entries === undefined) continue;
    for (const addr of entries) {
      if (!addr.internal && addr.family === "IPv4" && isPrivateOrLinkLocalIpv4(addr.address) && !seen.has(addr.address)) {
        seen.add(addr.address);
        addrs.push(addr.address);
      }
    }
  }
  return addrs;
}

function selectNonBackendProbePort(
  backendPort: number,
  preferredProbePort?: number | null,
): number {
  if (
    preferredProbePort !== undefined &&
    preferredProbePort !== null &&
    preferredProbePort > 0 &&
    preferredProbePort !== backendPort
  ) {
    return preferredProbePort;
  }
  return backendPort === 47822 ? 47823 : 47822;
}

export function collectHostPrivateProbeTargets(
  backendPort: number,
  deps?: OwnerHostInspectorDeps,
  preferredProbePort?: number | null,
): readonly HostProbeTarget[] {
  const targets: HostProbeTarget[] = [{ host: "169.254.169.254", port: 80 }];
  const seen = new Set<string>(["169.254.169.254"]);
  const port = selectNonBackendProbePort(backendPort, preferredProbePort);
  for (const ip of collectPrivateNonLoopbackIpv4Addresses(deps?.getNetworkInterfaces ?? networkInterfaces)) {
    if (seen.has(ip)) continue;
    seen.add(ip);
    targets.push({ host: ip, port });
    if (targets.length >= MAX_PRIVATE_TARGETS) break;
  }
  return targets;
}
