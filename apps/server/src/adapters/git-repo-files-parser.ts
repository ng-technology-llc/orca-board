import {
  AGENT_FILES_MAX_INDEX_FILES,
  AGENT_FILES_PATH_MAX_LENGTH,
  type AgentFilesUnavailableReason,
} from "@orca-board/contract";

const ABSOLUTE_PATH_RE = /^(?:\/|[A-Za-z]:[\\/])/u;
const NOT_IN_REPO_STDERR_RE =
  /not a git repository|must be run in a work tree|不是\s*git\s*仓库|必须在工作区中运行/iu;
const NON_REPO_FATAL_STDERR_RE =
  /dubious ownership|permission denied|cannot change to|no such file|unable to read current working directory/iu;

const utf8Decoder = new TextDecoder("utf-8", { fatal: true });

function decodeUtf8Strict(bytes: Uint8Array): string | null {
  try {
    return utf8Decoder.decode(bytes);
  } catch (err: unknown) {
    if (err instanceof TypeError) return null;
    throw err;
  }
}

export function parseGitRepoRootOutput(
  stdout: Buffer,
  maxPathLength = AGENT_FILES_PATH_MAX_LENGTH,
):
  | { readonly ok: true; readonly root: string }
  | { readonly ok: false; readonly reason: "unreadable_git_output" } {
  const decoded = decodeUtf8Strict(stdout);
  if (decoded === null) return { ok: false, reason: "unreadable_git_output" };
  const stripped = decoded.replace(/\r?\n$/u, "");
  if (
    stripped.length === 0 ||
    stripped.length > maxPathLength ||
    stripped.includes("\0") ||
    stripped.includes("\n") ||
    stripped.includes("\r") ||
    !ABSOLUTE_PATH_RE.test(stripped)
  ) {
    return { ok: false, reason: "unreadable_git_output" };
  }
  const normalized =
    stripped.length > 1 && stripped.endsWith("/") ? stripped.replace(/\/+$/u, "") : stripped;
  return { ok: true, root: normalized };
}

export interface ParseGitLsFilesOptions {
  readonly streamTruncated?: boolean;
  readonly maxFiles?: number;
  readonly maxPathLength?: number;
}

type DecodedEntryOutcome =
  | { readonly kind: "ok"; readonly path: string }
  | { readonly kind: "skip" }
  | { readonly kind: "overlong" }
  | { readonly kind: "invalid" };

function decodeRelativeEntry(rawSlice: Uint8Array, maxPathLength: number): DecodedEntryOutcome {
  if (rawSlice.length === 0) return { kind: "skip" };
  const decoded = decodeUtf8Strict(rawSlice);
  if (decoded === null) return { kind: "invalid" };
  if (decoded === "." || decoded === ".." || decoded.startsWith("/") || decoded.endsWith("/")) {
    return { kind: "skip" };
  }
  if (decoded.length > maxPathLength) return { kind: "overlong" };
  return { kind: "ok", path: decoded };
}

export function parseGitLsFilesOutput(
  stdout: Buffer,
  options: ParseGitLsFilesOptions = {},
):
  | { readonly ok: true; readonly paths: readonly string[]; readonly indexTruncated: boolean }
  | { readonly ok: false; readonly reason: "unreadable_git_output" } {
  const streamTruncated = options.streamTruncated === true;
  const maxFiles = options.maxFiles ?? AGENT_FILES_MAX_INDEX_FILES;
  const maxPathLength = options.maxPathLength ?? AGENT_FILES_PATH_MAX_LENGTH;

  if (stdout.length === 0) {
    return { ok: true, paths: [], indexTruncated: streamTruncated };
  }
  if (stdout[stdout.length - 1] !== 0 && !streamTruncated) {
    return { ok: false, reason: "unreadable_git_output" };
  }

  let indexTruncated = streamTruncated;
  const seen = new Set<string>();
  const paths: string[] = [];
  let start = 0;

  while (start < stdout.length) {
    const nullIndex = stdout.indexOf(0, start);
    if (nullIndex === -1) {
      indexTruncated = true;
      break;
    }
    const entry = decodeRelativeEntry(stdout.subarray(start, nullIndex), maxPathLength);
    start = nullIndex + 1;
    if (entry.kind === "invalid") return { ok: false, reason: "unreadable_git_output" };
    if (entry.kind === "overlong") {
      indexTruncated = true;
      continue;
    }
    if (entry.kind === "skip" || seen.has(entry.path)) continue;
    if (paths.length >= maxFiles) {
      indexTruncated = true;
      break;
    }
    seen.add(entry.path);
    paths.push(entry.path);
  }

  return { ok: true, paths, indexTruncated };
}

export function classifyGitExitReason(
  step: "rev_parse" | "ls_files",
  exitCode: number | null | undefined,
  stderrText: string,
): AgentFilesUnavailableReason {
  if (exitCode === 127) return "git_not_found";
  if (step === "rev_parse" && exitCode === 128) {
    if (NOT_IN_REPO_STDERR_RE.test(stderrText) || !NON_REPO_FATAL_STDERR_RE.test(stderrText)) {
      return "not_in_git_repo";
    }
  }
  return "git_command_failed";
}
