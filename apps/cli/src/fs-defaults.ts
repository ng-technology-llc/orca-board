import { access, readFile, realpath, stat } from "node:fs/promises";
import { homedir, userInfo } from "node:os";

/**
 * Returns the OS account home directory from passwd/userInfo, immune to
 * spoofed `HOME` environment variables (falls back to `homedir()` only when
 * `userInfo()` is unavailable, e.g. unmapped container UIDs).
 */
export function resolveSystemHomeDir(): string {
  try {
    const dir = userInfo().homedir;
    return dir.length > 0 ? dir : homedir();
  } catch (err: unknown) {
    if (err instanceof Error) {
      return homedir();
    }
    throw err;
  }
}

export interface FileIdentity {
  readonly dev: number | bigint;
  readonly ino: number | bigint;
}

export type ReadFileOutcome =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly kind: "not_found" | "fs_error"; readonly code: string };

export type RealPathOutcome =
  | { readonly ok: true; readonly path: string }
  | { readonly ok: false; readonly kind: "not_found" | "fs_error"; readonly code: string };

export type StatFileOutcome =
  | { readonly ok: true; readonly identity: FileIdentity; readonly isFile: boolean }
  | { readonly ok: false; readonly kind: "not_found" | "fs_error"; readonly code: string };

function extractFsErrorCode(err: unknown): string {
  if (typeof err === "object" && err !== null && "code" in err) {
    const code = err.code;
    if (typeof code === "string" && code.length > 0) {
      return code;
    }
  }
  return "UNKNOWN";
}

function classifyFsFailure(err: unknown): {
  readonly ok: false;
  readonly kind: "not_found" | "fs_error";
  readonly code: string;
} {
  const code = extractFsErrorCode(err);
  return {
    ok: false,
    kind: code === "ENOENT" || code === "ENOTDIR" ? "not_found" : "fs_error",
    code,
  };
}

export async function defaultReadFileOutcome(
  filePath: string,
): Promise<ReadFileOutcome> {
  try {
    return { ok: true, text: await readFile(filePath, "utf8") };
  } catch (err: unknown) {
    return classifyFsFailure(err);
  }
}

export async function defaultRealPathOutcome(
  filePath: string,
): Promise<RealPathOutcome> {
  try {
    return { ok: true, path: await realpath(filePath) };
  } catch (err: unknown) {
    return classifyFsFailure(err);
  }
}

export async function defaultStatFileOutcome(
  filePath: string,
): Promise<StatFileOutcome> {
  try {
    const info = await stat(filePath);
    return {
      ok: true,
      identity: { dev: info.dev, ino: info.ino },
      isFile: info.isFile(),
    };
  } catch (err: unknown) {
    return classifyFsFailure(err);
  }
}

export async function defaultFileExists(filePath: string): Promise<boolean> {
  try {
    await access(filePath);
    return true;
  } catch (err: unknown) {
    const failure = classifyFsFailure(err);
    return failure.kind === "not_found" ? false : false;
  }
}
