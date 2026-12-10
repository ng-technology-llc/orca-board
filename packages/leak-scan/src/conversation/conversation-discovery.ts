import { readdirSync, realpathSync, statSync, type Dirent } from "node:fs";
import { join, resolve } from "node:path";
import {
  readNonEmptyEnv,
  resolveAccountConfigDir,
  resolveEffectiveHomeDir,
  resolveXdgCacheHome,
  resolveXdgDataHome,
} from "@orca-board/host-runtime";
import type { OwnerQuoteConversationFormat } from "../leak-guard/owner-quote-conversation.ts";
import {
  isMissingTranscriptPathError,
  toTranscriptUnreadableError,
} from "./quote-cache-lock.ts";

export interface DiscoveredConversationFile {
  readonly format: OwnerQuoteConversationFormat;
  readonly path: string;
  readonly sessionId: string;
}

const CLAUDE_CONFIG_DIR_ENV = "CLAUDE_CONFIG_DIR";
const EXCLUDE_LIST_FILENAME = "owner-quote-exclude.txt";

function readDirEntriesQuietly(dirPath: string): readonly Dirent[] {
  try {
    return readdirSync(dirPath, { withFileTypes: true });
  } catch (err: unknown) {
    if (isMissingTranscriptPathError(err)) return [];
    throw toTranscriptUnreadableError(err);
  }
}

function isRegularFileQuietly(filePath: string): boolean {
  try {
    return statSync(filePath).isFile();
  } catch (err: unknown) {
    if (isMissingTranscriptPathError(err)) return false;
    throw toTranscriptUnreadableError(err);
  }
}

function isDirectoryQuietly(dirPath: string): boolean {
  try {
    return statSync(dirPath).isDirectory();
  } catch (err: unknown) {
    if (isMissingTranscriptPathError(err)) return false;
    throw toTranscriptUnreadableError(err);
  }
}

function canonicalizeQuietly(filePath: string): string {
  try {
    return realpathSync(filePath);
  } catch (err: unknown) {
    if (isMissingTranscriptPathError(err)) return resolve(filePath);
    throw toTranscriptUnreadableError(err);
  }
}

function recordIfUnique(
  seen: Set<string>,
  out: DiscoveredConversationFile[],
  format: OwnerQuoteConversationFormat,
  filePath: string,
  sessionId: string,
): void {
  const canonical = canonicalizeQuietly(filePath);
  if (seen.has(canonical)) return;
  seen.add(canonical);
  out.push({ format, path: canonical, sessionId });
}

function collectProjectJsonlFiles(
  projectDir: string,
  seen: Set<string>,
  out: DiscoveredConversationFile[],
): void {
  for (const fileEntry of readDirEntriesQuietly(projectDir)) {
    if (!fileEntry.name.endsWith(".jsonl")) continue;
    if (!fileEntry.isFile() && !fileEntry.isSymbolicLink()) continue;
    const candidate = join(projectDir, fileEntry.name);
    if (fileEntry.isSymbolicLink() && !isRegularFileQuietly(candidate)) continue;
    const sessionId = fileEntry.name.slice(0, -".jsonl".length);
    recordIfUnique(seen, out, "claude_code", candidate, sessionId);
  }
}

/**
 * Discovers top-level Claude Code session files under `<root>/projects/<project>/*.jsonl`,
 * skipping nested `subagents/` directories.
 */
function discoverClaudeFilesInRoot(
  rootDir: string,
  seen: Set<string>,
  out: DiscoveredConversationFile[],
): void {
  const projectsDir = join(rootDir, "projects");
  for (const projectEntry of readDirEntriesQuietly(projectsDir)) {
    if (!projectEntry.isDirectory() && !projectEntry.isSymbolicLink()) continue;
    collectProjectJsonlFiles(join(projectsDir, projectEntry.name), seen, out);
  }
}

/**
 * Discovers agy conversation transcripts under
 * `<root>/brain/<session>/.system_generated/logs/transcript.jsonl`.
 */
function discoverAgyFilesInRoot(
  rootDir: string,
  seen: Set<string>,
  out: DiscoveredConversationFile[],
): void {
  const brainDir = join(rootDir, "brain");
  for (const sessionEntry of readDirEntriesQuietly(brainDir)) {
    if (!sessionEntry.isDirectory() && !sessionEntry.isSymbolicLink()) continue;
    const candidate = join(
      brainDir,
      sessionEntry.name,
      ".system_generated",
      "logs",
      "transcript.jsonl",
    );
    if (!isRegularFileQuietly(candidate)) continue;
    recordIfUnique(seen, out, "agy", candidate, sessionEntry.name);
  }
}

/**
 * Discovers Claude Code and agy JSONL transcripts under the given root directories,
 * deduplicated by canonical path and sorted deterministically.
 */
export function discoverConversationFiles(
  roots: readonly string[],
): readonly DiscoveredConversationFile[] {
  const seen = new Set<string>();
  const out: DiscoveredConversationFile[] = [];
  for (const rawRoot of roots) {
    const trimmed = rawRoot.trim();
    if (trimmed.length === 0) continue;
    const rootDir = resolve(trimmed);
    discoverClaudeFilesInRoot(rootDir, seen, out);
    discoverAgyFilesInRoot(rootDir, seen, out);
  }
  out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  return out;
}

/**
 * Resolves the default conversation root directories for Claude Code and agy
 * (including `<XDG_DATA_HOME>/agy-swap/sessions/<slot>/antigravity-cli` when present).
 */
export function resolveDefaultOwnerQuoteRoots(
  env: Readonly<Record<string, string | undefined>> = process.env,
): readonly string[] {
  const homeDir = resolveEffectiveHomeDir(env);
  const claudeRoot = readNonEmptyEnv(env, CLAUDE_CONFIG_DIR_ENV) ?? join(homeDir, ".claude");
  const agyDirectRoot = join(homeDir, ".gemini", "antigravity-cli");
  const roots: string[] = [claudeRoot, agyDirectRoot];

  const agySwapSessionsDir = join(resolveXdgDataHome({ env, homeDir }), "agy-swap", "sessions");
  for (const slotEntry of readDirEntriesQuietly(agySwapSessionsDir)) {
    if (!slotEntry.isDirectory() && !slotEntry.isSymbolicLink()) continue;
    const candidate = join(agySwapSessionsDir, slotEntry.name, "antigravity-cli");
    if (isDirectoryQuietly(candidate)) {
      roots.push(candidate);
    }
  }
  return roots;
}

/**
 * Resolves the default local cache directory for the owner-quote hash index,
 * honoring `XDG_CACHE_HOME` per XDG Base Directory Spec.
 */
export function resolveDefaultOwnerQuoteCacheDir(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  return join(resolveXdgCacheHome({ env }), "orca-board", "owner-quote");
}

/**
 * Resolves the default local exclude-list path under the account config
 * directory (`$XDG_CONFIG_HOME/orca-board/owner-quote-exclude.txt`, or
 * `~/.config/orca-board/owner-quote-exclude.txt` when unset or relative).
 */
export function resolveDefaultOwnerQuoteExcludeFile(
  env: Readonly<Record<string, string | undefined>> = process.env,
): string {
  return join(resolveAccountConfigDir({ env }), EXCLUDE_LIST_FILENAME);
}
