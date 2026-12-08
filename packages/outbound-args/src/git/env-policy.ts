import type { EnvRecord } from "./argv.ts";

/**
 * Single-source environment whitelist for `guard` mode when invoking real `git`
 * (alias lookup, remote URL lookup, pre-push extraction, push, and passthrough).
 *
 * Every entry exists for a concrete developer workflow reason (system paths,
 * terminal/locale, SSH agent, GPG/SSH signing, interactive editor, commit
 * identity, HTTPS proxy/CA). Everything NOT listed here — including ALL
 * `GIT_CONFIG*`, `GIT_DIR`, `GIT_COMMON_DIR`, `GIT_WORK_TREE`, `GIT_EXEC_PATH`,
 * `GIT_SSH*`, `GIT_PAGER`, `GIT_EDITOR`, `GIT_ASKPASS`, `GIT_EXTERNAL_DIFF`,
 * `PAGER`, `SSH_ASKPASS`, `LD_PRELOAD`, `BASH_ENV`, `NODE_OPTIONS` — is stripped
 * so real `git` sees the exact same environment the guard inspected.
 */
export const GIT_GUARD_ENV_WHITELIST: ReadonlySet<string> = new Set([
  // System & process essentials (locate ~/.gitconfig, ~/.ssh, ~/.gnupg, helpers, temp files)
  "HOME",
  "PATH",
  "USER",
  "LOGNAME",
  "SHELL",
  "TMPDIR",
  "TMP",
  "TEMP",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
  "XDG_RUNTIME_DIR",

  // Terminal & locale (display, colors, UTF-8 commit messages, timestamps)
  "TERM",
  "COLORTERM",
  "NO_COLOR",
  "CLICOLOR",
  "CLICOLOR_FORCE",
  "COLUMNS",
  "LINES",
  "LANG",
  "LANGUAGE",
  "LC_ALL",
  "LC_CTYPE",
  "LC_MESSAGES",
  "LC_COLLATE",
  "LC_TIME",
  "TZ",

  // SSH transport & agent (never SSH_ASKPASS / GIT_SSH / GIT_SSH_COMMAND)
  "SSH_AUTH_SOCK",
  "SSH_AGENT_PID",
  "SSH_CONNECTION",
  "SSH_TTY",

  // GPG & SSH commit/tag signing (pinentry & desktop keyring sockets)
  "GNUPGHOME",
  "GPG_TTY",
  "GPG_AGENT_INFO",
  "DBUS_SESSION_BUS_ADDRESS",
  "DISPLAY",
  "WAYLAND_DISPLAY",
  "XAUTHORITY",

  // Interactive commit/rebase editor (guard mode only; validated against command injection)
  "EDITOR",
  "VISUAL",

  // Author & committer identity
  "GIT_AUTHOR_NAME",
  "GIT_AUTHOR_EMAIL",
  "GIT_AUTHOR_DATE",
  "GIT_COMMITTER_NAME",
  "GIT_COMMITTER_EMAIL",
  "GIT_COMMITTER_DATE",

  // HTTPS proxy & TLS CA bundle (never GIT_SSL_NO_VERIFY)
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "CURL_CA_BUNDLE",
]);

/**
 * Stricter environment whitelist for AI-account mode: drops interactive editor,
 * shell, and desktop keyring socket variables.
 */
export const GIT_AI_ENV_WHITELIST: ReadonlySet<string> = new Set(
  [...GIT_GUARD_ENV_WHITELIST].filter(
    (key) =>
      key !== "EDITOR" &&
      key !== "VISUAL" &&
      key !== "SHELL" &&
      key !== "DBUS_SESSION_BUS_ADDRESS" &&
      key !== "DISPLAY" &&
      key !== "WAYLAND_DISPLAY" &&
      key !== "XAUTHORITY",
  ),
);

const EDITOR_SHELL_META_RE = /[;&|`$()<>\r\n]/u;
const DISALLOWED_EDITOR_BINS: ReadonlySet<string> = new Set([
  "git",
  "sh",
  "bash",
  "zsh",
  "dash",
  "ksh",
  "fish",
  "node",
  "python",
  "python3",
  "perl",
  "ruby",
  "env",
]);

const EXTRA_DISALLOWED_NON_GIT_ENV_KEYS: ReadonlySet<string> = new Set([
  "PAGER",
  "SSH_ASKPASS",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "BASH_ENV",
  "ENV",
]);

export function isSafeEditorEnvValue(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed.length === 0 || EDITOR_SHELL_META_RE.test(trimmed)) return false;
  const firstToken = trimmed.split(/\s+/u)[0] ?? "";
  const slashIdx = firstToken.lastIndexOf("/");
  const base = (slashIdx === -1 ? firstToken : firstToken.slice(slashIdx + 1)).toLowerCase();
  return base.length > 0 && !DISALLOWED_EDITOR_BINS.has(base);
}

/**
 * Produces a clean environment containing ONLY whitelisted variables for real `git`.
 */
export function sanitizeGitEnv(
  env: EnvRecord | undefined,
  mode: "guard" | "ai-account" = "guard",
): Record<string, string> {
  const out: Record<string, string> = {};
  if (env === undefined) return out;
  const allowSet = mode === "ai-account" ? GIT_AI_ENV_WHITELIST : GIT_GUARD_ENV_WHITELIST;
  for (const [key, val] of Object.entries(env)) {
    if (val === undefined || !allowSet.has(key)) continue;
    if ((key === "EDITOR" || key === "VISUAL") && !isSafeEditorEnvValue(val)) continue;
    out[key] = val;
  }
  return out;
}

/**
 * Lists non-whitelisted `GIT_*` or command-injecting environment variables set
 * by the caller (used by AI-account mode to fail closed instead of silently dropping).
 */
export function findDisallowedGitEnvVars(env: EnvRecord | undefined): readonly string[] {
  if (env === undefined) return [];
  const bad: string[] = [];
  for (const [key, val] of Object.entries(env)) {
    if (val === undefined || val.length === 0) continue;
    if (key.startsWith("GIT_") && !GIT_AI_ENV_WHITELIST.has(key)) {
      bad.push(key);
    } else if (EXTRA_DISALLOWED_NON_GIT_ENV_KEYS.has(key) || key.startsWith("DYLD_")) {
      bad.push(key);
    }
  }
  return bad.sort();
}
