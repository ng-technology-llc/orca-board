import { constants as fsConstants } from "node:fs";
import { access, readFile, stat } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { resolvePrivateGitleaksConfigFile } from "@orca-board/host-runtime";
import { formatUnknownError, getErrorCode, isIgnorableFsProbeError } from "../shared/types.ts";

export type PrivateConfigCheckResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly code: "not_found" | "not_file" | "no_rules" | "io_error"; readonly detail?: string };

export async function inspectPrivateConfigReadable(
  filePath: string,
): Promise<PrivateConfigCheckResult> {
  try {
    const info = await stat(filePath);
    if (!info.isFile()) return { ok: false, code: "not_file" };
    await access(filePath, fsConstants.R_OK);
    const content = await readFile(filePath, "utf8");
    const hasRule = content
      .split(/\r?\n/)
      .some((line) => /^\s*\[\[rules\]\]\s*(?:#.*)?$/.test(line));
    if (!hasRule) return { ok: false, code: "no_rules" };
    return { ok: true };
  } catch (err: unknown) {
    if (getErrorCode(err) === "ENOENT") {
      return { ok: false, code: "not_found" };
    }
    return { ok: false, code: "io_error", detail: formatUnknownError(err) };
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

export function resolvePrivateConfigPath(
  env: Readonly<Record<string, string | undefined>>,
  homeDir: string,
): string {
  const fromEnv = env["ORCA_BOARD_PRIVATE_GITLEAKS"]?.trim();
  return fromEnv !== undefined && fromEnv.length > 0
    ? fromEnv
    : resolvePrivateGitleaksConfigFile({ env, homeDir });
}
