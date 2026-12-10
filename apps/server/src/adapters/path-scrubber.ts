import { basename } from "node:path";
import {
  ExecutableNameSchema,
  SanitizedFilePathSchema,
  SanitizedTerminalTitleSchema,
  hasUnscrubbedHomePath,
  type ExecutableName,
  type SanitizedFilePath,
  type SanitizedTerminalTitle,
} from "@orca-board/contract";

const ANSI_CSI_GLOBAL = new RegExp(`${String.fromCharCode(0x1b)}\\[[0-9;?]*[ -/]*[@-~]`, "gu");
const CONTROL_AND_FORMAT_GLOBAL = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
const FILE_URI_HOME_GLOBAL =
  /file:\/\/[^/\s"'`<>)}\],;:]*\/+(?:(?:home|Users)\/+[^/\s"'`<>)}\],;:]+|root(?=\/|[\s"'`<>)}\],;:]|$)|[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s"'`<>)}\],;:]+)/giu;
const POSIX_HOME_GLOBAL =
  /(^|[^A-Za-z0-9_.~/-])\/+(?:(?:home|Users)\/+[^/\s"'`<>)}\],;:]+|root(?=\/|[\s"'`<>)}\],;:]|$))/gu;
const WINDOWS_HOME_GLOBAL =
  /(^|[^A-Za-z0-9_.~\\/-])[A-Za-z]:[\\/]+Users[\\/]+[^\\/\s"'`<>)}\],;:]+/giu;

function escapeRegexLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function scrubExplicitHomeDir(text: string, homeDir: string | undefined): string {
  if (homeDir === undefined) {
    return text;
  }
  const normalized = homeDir.trim().replace(/[\\/]+$/u, "");
  if (normalized.length <= 1) {
    return text;
  }
  const pattern = new RegExp(
    `${escapeRegexLiteral(normalized)}(?=[\\\\/\\s"'\\x60<>)}\\]\\x2c;:]|$)`,
    "gu",
  );
  return text.replace(pattern, "~");
}

/**
 * Scrubs OS home directory prefixes (`/home/<user>`, `/Users/<user>`, `/root`,
 * `C:\Users\<user>`, `file://` home URIs, and an optional explicit `homeDir`)
 * from any string destined for conversation blocks, diffs, titles, or outputs.
 */
export function scrubHomePaths(text: string, homeDir?: string): string {
  let out = scrubExplicitHomeDir(text, homeDir);
  out = out.replace(FILE_URI_HOME_GLOBAL, "~");
  out = out.replace(POSIX_HOME_GLOBAL, "$1~");
  out = out.replace(WINDOWS_HOME_GLOBAL, "$1~");
  return out;
}

function stripControlChars(text: string): string {
  return text
    .replace(ANSI_CSI_GLOBAL, "")
    .replace(CONTROL_AND_FORMAT_GLOBAL, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

export function sanitizeFilePath(
  rawPath: string,
  homeDir?: string,
): SanitizedFilePath | null {
  const scrubbed = stripControlChars(scrubHomePaths(rawPath, homeDir));
  if (scrubbed.length === 0 || hasUnscrubbedHomePath(scrubbed)) {
    return null;
  }
  const clipped = scrubbed.length > 500 ? scrubbed.slice(0, 500).trim() : scrubbed;
  const parsed = SanitizedFilePathSchema.safeParse(clipped);
  return parsed.success ? parsed.data : null;
}

export function sanitizeTerminalTitle(
  rawTitle: string,
  homeDir?: string,
): SanitizedTerminalTitle | null {
  const scrubbed = stripControlChars(scrubHomePaths(rawTitle, homeDir));
  if (scrubbed.length === 0 || hasUnscrubbedHomePath(scrubbed)) {
    return null;
  }
  const clipped = scrubbed.length > 500 ? scrubbed.slice(0, 500).trim() : scrubbed;
  const parsed = SanitizedTerminalTitleSchema.safeParse(clipped);
  return parsed.success ? parsed.data : null;
}

export function truncateUtf16Safe(value: string, maxUnits: number): string {
  if (value.length <= maxUnits) return value;
  const last = value.charCodeAt(maxUnits - 1);
  const next = value.charCodeAt(maxUnits);
  const cut =
    last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff
      ? maxUnits - 1
      : maxUnits;
  return value.slice(0, cut);
}

export function sanitizeExecutableName(rawCommand: string | null | undefined): ExecutableName | null {
  if (rawCommand === null || rawCommand === undefined) {
    return null;
  }
  const trimmed = rawCommand.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const withoutLoginDash = trimmed.startsWith("-") ? trimmed.slice(1) : trimmed;
  const firstToken = withoutLoginDash.split(/\s+/u)[0] ?? "";
  const base = basename(firstToken.replaceAll("\\", "/")).slice(0, 120);
  const parsed = ExecutableNameSchema.safeParse(base);
  return parsed.success ? parsed.data : null;
}
