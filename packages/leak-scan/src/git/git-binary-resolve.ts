import {
  accessSync,
  closeSync,
  constants as fsConstants,
  openSync,
  readSync,
  statSync,
} from "node:fs";
import { delimiter, join } from "node:path";

const GIT_SHIM_MARKERS: readonly string[] = [
  "check-git-push.mjs",
  "check-git-push.ts",
  "git-push-shim.sh",
  "ORCA_BOARD_SHIM_DIGEST",
];

const SHIM_PROBE_BYTES = 4096;

function isExecutableRegularFile(filePath: string): boolean {
  try {
    const st = statSync(filePath);
    if (!st.isFile()) return false;
    accessSync(filePath, fsConstants.X_OK);
    return true;
  } catch (err: unknown) {
    if (err !== null && typeof err === "object" && "code" in err) return false;
    throw err;
  }
}

function isGitShimScript(filePath: string): boolean {
  let fd: number | undefined;
  try {
    fd = openSync(filePath, "r");
    const buf = Buffer.allocUnsafe(SHIM_PROBE_BYTES);
    const bytesRead = readSync(fd, buf, 0, SHIM_PROBE_BYTES, 0);
    if (bytesRead < 2 || buf[0] !== 0x23 || buf[1] !== 0x21) return false;
    const head = buf.subarray(0, bytesRead).toString("utf8");
    return GIT_SHIM_MARKERS.some((marker) => head.includes(marker));
  } catch (err: unknown) {
    if (err !== null && typeof err === "object" && "code" in err) return false;
    throw err;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/**
 * Resolves bare `"git"` directly to the underlying system `git` binary by
 * skipping installed orca-board `git` shims on `PATH`. Explicit paths are
 * returned unchanged.
 */
export function resolveNonShimGitBinary(
  gitBin: string,
  env: Readonly<Record<string, string | undefined>>,
): string {
  if (gitBin !== "git") return gitBin;
  const pathVal = env["PATH"] ?? "";
  if (pathVal.length === 0) return gitBin;
  for (const dir of pathVal.split(delimiter)) {
    if (dir.length === 0) continue;
    const candidate = join(dir, "git");
    if (!isExecutableRegularFile(candidate)) continue;
    if (isGitShimScript(candidate)) continue;
    return candidate;
  }
  return gitBin;
}
