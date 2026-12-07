import { createHash } from "node:crypto";
import { chmod, lstat, readdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { compareCodeUnitOrder, formatUnknownError, isEnoentError } from "../check-shared.ts";
import { REINSTALL_SHIMS_HINT } from "./shim-config.ts";

const SHA256_HEX_RE = /^[0-9a-f]{64}$/u;

const REQUIRED_SNAPSHOT_FILES: readonly string[] = [
  "check-git-push.mjs",
  "check-outbound-github.mjs",
  "git-push-hooks/pre-push",
  "manifest.json",
];

const EXECUTABLE_SNAPSHOT_FILES: ReadonlySet<string> = new Set([
  "git-push-hooks/pre-push",
]);

export type SnapshotDigestResult =
  | { readonly ok: true; readonly digest: string; readonly files: readonly string[] }
  | { readonly ok: false; readonly reason: string };

async function collectSnapshotEntries(
  rootDir: string,
  relPrefix: string,
  files: string[],
  dirs: string[],
): Promise<string | null> {
  const currentDir = relPrefix.length > 0 ? join(rootDir, relPrefix) : rootDir;
  const entries = await readdir(currentDir);
  for (const name of entries.sort(compareCodeUnitOrder)) {
    const rel = relPrefix.length > 0 ? `${relPrefix}/${name}` : name;
    const fullPath = join(rootDir, rel);
    const info = await lstat(fullPath);
    if (info.isSymbolicLink()) {
      return `快照目录包含非法符号链接：${rel}`;
    }
    if (info.isDirectory()) {
      dirs.push(rel);
      const err = await collectSnapshotEntries(rootDir, rel, files, dirs);
      if (err !== null) return err;
    } else if (info.isFile()) {
      files.push(rel);
    } else {
      return `快照目录包含非法文件类型：${rel}`;
    }
  }
  return null;
}

export async function computeSnapshotDigest(
  releaseDir: string,
  options?: { readonly requireManifest?: boolean },
): Promise<SnapshotDigestResult> {
  const files: string[] = [];
  const dirs: string[] = [];
  try {
    const rootInfo = await lstat(releaseDir);
    if (!rootInfo.isDirectory() || rootInfo.isSymbolicLink()) {
      return { ok: false, reason: "快照路径不是普通目录" };
    }
    const walkErr = await collectSnapshotEntries(releaseDir, "", files, dirs);
    if (walkErr !== null) return { ok: false, reason: walkErr };
  } catch (err: unknown) {
    return { ok: false, reason: `读取快照目录失败（${formatUnknownError(err)}）` };
  }

  const fileSet = new Set(files);
  const required =
    options?.requireManifest === false
      ? REQUIRED_SNAPSHOT_FILES.filter((item) => item !== "manifest.json")
      : REQUIRED_SNAPSHOT_FILES;
  for (const req of required) {
    if (!fileSet.has(req)) {
      return { ok: false, reason: `快照缺少核心文件：${req}` };
    }
  }

  const sortedFiles = [...files].sort(compareCodeUnitOrder);
  const hash = createHash("sha256");
  for (const rel of sortedFiles) {
    hash.update(rel);
    hash.update("\0");
    hash.update(await readFile(join(releaseDir, rel)));
    hash.update("\0");
  }
  return { ok: true, digest: hash.digest("hex"), files: sortedFiles };
}

export async function lockSnapshotReadonly(releaseDir: string): Promise<void> {
  const files: string[] = [];
  const dirs: string[] = [];
  const walkErr = await collectSnapshotEntries(releaseDir, "", files, dirs);
  if (walkErr !== null) {
    throw new Error(walkErr);
  }
  for (const rel of files) {
    const mode = EXECUTABLE_SNAPSHOT_FILES.has(rel) ? 0o555 : 0o444;
    await chmod(join(releaseDir, rel), mode);
  }
  const deepestFirst = [...dirs].sort((a, b) => b.split("/").length - a.split("/").length);
  for (const rel of deepestFirst) {
    await chmod(join(releaseDir, rel), 0o555);
  }
  await chmod(releaseDir, 0o555);
}

export async function verifySnapshotReadonlyPermissions(releaseDir: string): Promise<boolean> {
  const files: string[] = [];
  const dirs: string[] = [];
  try {
    const rootInfo = await lstat(releaseDir);
    if (!rootInfo.isDirectory() || (rootInfo.mode & 0o222) !== 0) return false;
    const walkErr = await collectSnapshotEntries(releaseDir, "", files, dirs);
    if (walkErr !== null) return false;
    for (const rel of dirs) {
      const info = await lstat(join(releaseDir, rel));
      if ((info.mode & 0o222) !== 0) return false;
    }
    for (const rel of files) {
      const info = await lstat(join(releaseDir, rel));
      if ((info.mode & 0o222) !== 0) return false;
    }
    return true;
  } catch (err: unknown) {
    if (isEnoentError(err)) return false;
    throw err;
  }
}

export async function unlockTreeWritable(rootDir: string): Promise<void> {
  let rootInfo;
  try {
    rootInfo = await lstat(rootDir);
  } catch (err: unknown) {
    if (isEnoentError(err)) return;
    throw err;
  }
  if (rootInfo.isSymbolicLink()) return;
  if (!rootInfo.isDirectory()) {
    await chmod(rootDir, 0o600);
    return;
  }
  await chmod(rootDir, 0o700);
  for (const name of await readdir(rootDir)) {
    await unlockTreeWritable(join(rootDir, name));
  }
}

export async function verifyRuntimeSnapshotIntegrity(params: {
  readonly scriptPath: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}): Promise<string | null> {
  const expectedDigest = params.env["ORCA_BOARD_SHIM_DIGEST"]?.trim();
  const isBundledSnapshot = params.scriptPath.endsWith(".mjs");
  if (!isBundledSnapshot && (expectedDigest === undefined || expectedDigest.length === 0)) {
    return null;
  }
  if (expectedDigest === undefined || !SHA256_HEX_RE.test(expectedDigest)) {
    return `防泄露替身快照完整性校验失败：缺少有效的 ORCA_BOARD_SHIM_DIGEST 摘要。${REINSTALL_SHIMS_HINT}`;
  }
  const actual = await computeSnapshotDigest(dirname(params.scriptPath));
  if (!actual.ok) {
    return `防泄露替身快照完整性校验失败：${actual.reason}。${REINSTALL_SHIMS_HINT}`;
  }
  if (actual.digest !== expectedDigest) {
    return `防泄露替身快照完整性校验失败：快照文件已被改动或损坏（摘要不匹配）。${REINSTALL_SHIMS_HINT}`;
  }
  return null;
}
