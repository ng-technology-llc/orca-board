import { constants as fsConstants } from "node:fs";
import { access, open, readFile, realpath, stat } from "node:fs/promises";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import {
  captureCommand,
  formatUnknownError,
  getErrorCode,
  isIgnorableFsProbeError,
} from "./types.ts";

export async function checkPrivateConfigReadable(
  filePath: string,
): Promise<string | null> {
  try {
    const info = await stat(filePath);
    if (!info.isFile()) return "路径不是普通文件";
    await access(filePath, fsConstants.R_OK);
    const content = await readFile(filePath, "utf8");
    const hasRule = content
      .split(/\r?\n/)
      .some((line) => /^\s*\[\[rules\]\]\s*(?:#.*)?$/.test(line));
    if (!hasRule) return "配置未包含任何 [[rules]] 规则";
    return null;
  } catch (err: unknown) {
    return getErrorCode(err) === "ENOENT"
      ? "文件不存在"
      : formatUnknownError(err);
  }
}

export async function isExecutableFile(filePath: string): Promise<boolean> {
  try {
    const info = await stat(filePath);
    if (!info.isFile()) return false;
    await access(filePath, fsConstants.X_OK);
    return true;
  } catch (err: unknown) {
    if (isIgnorableFsProbeError(err)) return false;
    throw err;
  }
}

export async function hasExecutableCommand(
  commandName: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<boolean> {
  if (commandName.includes("/")) {
    return isExecutableFile(commandName);
  }
  for (const dir of (env["PATH"] ?? "").split(delimiter)) {
    if (dir.length === 0) continue;
    if (await isExecutableFile(join(dir, commandName))) return true;
  }
  return false;
}

const WRAPPER_HEAD_BYTES = 4096;

async function readHeadUtf8(filePath: string, size: number): Promise<string> {
  const bytesToRead = Math.min(size, WRAPPER_HEAD_BYTES);
  const fh = await open(filePath, "r");
  try {
    const buf = Buffer.alloc(bytesToRead);
    const { bytesRead } = await fh.read(buf, 0, bytesToRead, 0);
    return buf.subarray(0, bytesRead).toString("utf8");
  } finally {
    await fh.close();
  }
}

async function isSelfOrUnusableBinary(
  candidatePath: string,
  skipPaths: ReadonlySet<string>,
  wrapperMarkers: readonly string[],
): Promise<boolean> {
  if (skipPaths.has(resolve(candidatePath))) return true;
  try {
    const candidateReal = await realpath(candidatePath);
    if (skipPaths.has(candidateReal)) return true;
    const info = await stat(candidateReal);
    if (!info.isFile()) return true;
    await access(candidateReal, fsConstants.X_OK);
    if (info.size > 0) {
      const head = await readHeadUtf8(candidateReal, info.size);
      if (head.startsWith("#!") && wrapperMarkers.some((marker) => head.includes(marker))) {
        return true;
      }
    }
    return false;
  } catch (err: unknown) {
    if (isIgnorableFsProbeError(err)) return true;
    throw err;
  }
}

async function collectSkipRealPaths(
  candidates: ReadonlyArray<string | undefined>,
): Promise<ReadonlySet<string>> {
  const skipPaths = new Set<string>();
  for (const candidate of candidates) {
    if (candidate === undefined || candidate.length === 0) continue;
    skipPaths.add(resolve(candidate));
    try {
      skipPaths.add(await realpath(candidate));
    } catch (err: unknown) {
      if (isIgnorableFsProbeError(err)) continue;
      throw err;
    }
  }
  return skipPaths;
}

export async function verifyExplicitRealBinary(params: {
  readonly candidatePath: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly shimEnvVar: string;
  readonly selfPaths: readonly string[];
  readonly wrapperMarkers: readonly string[];
}): Promise<boolean> {
  if (!isAbsolute(params.candidatePath)) return false;
  const skipRealPaths = await collectSkipRealPaths([
    ...params.selfPaths,
    params.env[params.shimEnvVar]?.trim(),
  ]);
  return !(await isSelfOrUnusableBinary(
    params.candidatePath,
    skipRealPaths,
    params.wrapperMarkers,
  ));
}

export async function findRealBinary(params: {
  readonly binaryName: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly shimEnvVar: string;
  readonly realEnvVar: string;
  readonly selfPaths: readonly string[];
  readonly wrapperMarkers: readonly string[];
}): Promise<string | null> {
  const skipRealPaths = await collectSkipRealPaths([
    ...params.selfPaths,
    params.env[params.shimEnvVar]?.trim(),
  ]);

  const explicit = params.env[params.realEnvVar]?.trim();
  if (explicit !== undefined && explicit.length > 0) {
    return (await isSelfOrUnusableBinary(explicit, skipRealPaths, params.wrapperMarkers))
      ? null
      : explicit;
  }

  for (const dir of (params.env["PATH"] ?? "").split(delimiter)) {
    if (dir.length === 0) continue;
    const candidate = join(dir, params.binaryName);
    if (!(await isSelfOrUnusableBinary(candidate, skipRealPaths, params.wrapperMarkers))) {
      return candidate;
    }
  }
  return null;
}

export async function verifyGitBinary(
  gitBin: string,
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
): Promise<string | null> {
  const res = await captureCommand(gitBin, ["--version"], cwd, env);
  if (res.exitCode !== 0 || !/^git version\b/i.test(res.stdout.trim())) {
    return "指定的 git 可执行文件无效（--version 校验失败）";
  }
  return null;
}
