import type { HerdrTerminal } from "../adapters/herdr-types.ts";

/** Trims whitespace and trailing path separators so equivalent paths share a cache key. */
export function normalizeWorkingDirKey(cwd: string): string {
  const trimmed = cwd.trim();
  return trimmed.length > 1 ? trimmed.replace(/[\\/]+$/u, "") : trimmed;
}

/** Prefers the foreground process working directory and falls back to the terminal working directory. */
export function resolveAgentWorkingDir(terminal: HerdrTerminal | null): string | null {
  if (terminal === null) return null;
  const foregroundCwd = terminal.foreground?.cwd.trim();
  if (foregroundCwd !== undefined && foregroundCwd.length > 0) return foregroundCwd;
  const terminalCwd = terminal.cwd.trim();
  return terminalCwd.length > 0 ? terminalCwd : null;
}
