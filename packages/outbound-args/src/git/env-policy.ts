import type { EnvRecord } from "./argv.ts";

/**
 * Single-source environment whitelist for `guard` mode when invoking real `git`
 * (alias lookup, remote URL lookup, pre-push extraction, push, and passthrough).
 *
 * Every entry exists for a concrete developer workflow reason (system paths,
 * terminal/locale, SSH agent, GPG/SSH signing, validated interactive editor,
 * commit identity, HTTPS proxy/CA).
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
  "GIT_EDITOR",
  "GIT_SEQUENCE_EDITOR",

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
      key !== "GIT_EDITOR" &&
      key !== "GIT_SEQUENCE_EDITOR" &&
      key !== "SHELL" &&
      key !== "DBUS_SESSION_BUS_ADDRESS" &&
      key !== "DISPLAY" &&
      key !== "WAYLAND_DISPLAY" &&
      key !== "XAUTHORITY",
  ),
);

/**
 * Behavior-changing / config-injecting / repo-switching environment variables
 * explicitly DENIED (never silently dropped) in both `guard` and `ai-account` modes.
 */
export const GIT_GUARD_DENIED_ENV_KEYS: ReadonlySet<string> = new Set([
  "GIT_CONFIG",
  "GIT_CONFIG_COUNT",
  "GIT_CONFIG_PARAMETERS",
  "GIT_CONFIG_SYSTEM",
  "GIT_DIR",
  "GIT_COMMON_DIR",
  "GIT_WORK_TREE",
  "GIT_INDEX_FILE",
  "GIT_OBJECT_DIRECTORY",
  "GIT_ALTERNATE_OBJECT_DIRECTORIES",
  "GIT_NAMESPACE",
  "GIT_SUPER_PREFIX",
  "GIT_ATTR_SOURCE",
  "GIT_TEMPLATE_DIR",
  "GIT_SSH",
  "GIT_SSH_COMMAND",
  "GIT_ASKPASS",
  "GIT_PAGER",
  "GIT_EXTERNAL_DIFF",
  "GIT_PROXY_COMMAND",
  "GIT_UPLOAD_PACK",
  "GIT_RECEIVE_PACK",
  "SSH_ASKPASS",
  "LD_PRELOAD",
  "BASH_ENV",
  "ENV",
]);

/**
 * Benign hook/test-isolation vars stripped in `guard` mode (e.g. real `git`
 * automatically sets `GIT_EXEC_PATH` and `GIT_PREFIX` inside repo hooks, and
 * test harnesses set `GIT_CONFIG_GLOBAL=/dev/null` + `GIT_CONFIG_NOSYSTEM=1`),
 * while still explicitly rejected in `ai-account` mode.
 */
const GUARD_STRIPPED_BENIGN_GIT_VARS: ReadonlySet<string> = new Set([
  "GIT_EXEC_PATH",
  "GIT_PREFIX",
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_NOSYSTEM",
]);

const EDITOR_ENV_KEYS: ReadonlySet<string> = new Set([
  "EDITOR",
  "VISUAL",
  "GIT_EDITOR",
  "GIT_SEQUENCE_EDITOR",
]);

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

const EXTRA_AI_ONLY_DENIED_ENV_KEYS: ReadonlySet<string> = new Set([
  "PAGER",
  "LD_LIBRARY_PATH",
]);

export function isSafeEditorEnvValue(raw: string): boolean {
  const trimmed = raw.trim();
  if (trimmed === ":" || trimmed === "true") return true;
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
    if (EDITOR_ENV_KEYS.has(key) && !isSafeEditorEnvValue(val)) continue;
    out[key] = val;
  }
  return out;
}

function isDisallowedGitEnvKeyInMode(
  key: string,
  val: string,
  mode: "guard" | "ai-account",
): boolean {
  if (
    GIT_GUARD_DENIED_ENV_KEYS.has(key) ||
    key.startsWith("GIT_CONFIG_KEY_") ||
    key.startsWith("GIT_CONFIG_VALUE_") ||
    key.startsWith("DYLD_")
  ) {
    return true;
  }
  if (mode === "guard") {
    if ((key === "GIT_EDITOR" || key === "GIT_SEQUENCE_EDITOR") && !isSafeEditorEnvValue(val)) {
      return true;
    }
    if (key.startsWith("GIT_") && !GIT_GUARD_ENV_WHITELIST.has(key) && !GUARD_STRIPPED_BENIGN_GIT_VARS.has(key)) {
      return true;
    }
    return false;
  }
  return (
    (key.startsWith("GIT_") && !GIT_AI_ENV_WHITELIST.has(key)) ||
    EXTRA_AI_ONLY_DENIED_ENV_KEYS.has(key)
  );
}

/**
 * Lists disallowed environment variables that must be rejected explicitly
 * (never silently dropped) for the given mode.
 */
export function findDisallowedGitEnvVars(
  env: EnvRecord | undefined,
  mode: "guard" | "ai-account" = "ai-account",
): readonly string[] {
  if (env === undefined) return [];
  const bad: string[] = [];
  for (const [key, val] of Object.entries(env)) {
    if (val === undefined || val.length === 0) continue;
    if (isDisallowedGitEnvKeyInMode(key, val, mode)) bad.push(key);
  }
  return bad.sort();
}
