import {
  isValidGithubNoreplyEmail,
  isValidLinuxUsername,
  isValidMachineName,
  isValidRemoteHost,
  parseValidOrcaUrl,
  shellQuote,
  type ParsedOrcaUrl,
} from "./shell-validation.ts";

export interface HardenedViaOptions {
  readonly aiUser: string;
  readonly aiHomeDir?: string;
  readonly remoteHost?: string;
  readonly usePrivateRuntimeDir?: boolean;
}

export interface HcMachineAddOptions extends HardenedViaOptions {
  readonly machineName: string;
  readonly hcSession?: string;
}

export interface AiAccountProvisionOptions {
  readonly aiUser: string;
  readonly orcaUrl: string;
  readonly gitUserName?: string;
  readonly gitNoreplyEmail?: string;
  readonly publicSkillUrls?: readonly string[];
}

const CLEAN_SYSTEM_PATH = "/usr/local/bin:/usr/bin:/bin";

/**
 * Builds the hardened `hc machine add --via` command required by ADR 0018 & #95:
 * wraps with `env -i`, sets a clean PATH containing AI account `~/.local/bin`,
 * and `cd "$HOME"` before executing the remote shell line so owner CWD and
 * SUDO_* / secret environment variables never leak into the AI account.
 */
export function buildHardenedHerdrViaCommand(opts: HardenedViaOptions): string {
  if (!isValidLinuxUsername(opts.aiUser)) {
    throw new Error(`Invalid AI account username: ${opts.aiUser}`);
  }
  if (opts.remoteHost !== undefined && !isValidRemoteHost(opts.remoteHost)) {
    throw new Error(`Invalid remote host: ${opts.remoteHost}`);
  }
  const aiHome = opts.aiHomeDir ?? `/home/${opts.aiUser}`;
  const pathEnv = `${aiHome}/.local/bin:${CLEAN_SYSTEM_PATH}`;
  const runtimeDir = `${aiHome}/.local/state/orca-runtime`;
  const envPairs = [
    `HOME=${aiHome}`,
    `USER=${opts.aiUser}`,
    `LOGNAME=${opts.aiUser}`,
    "LANG=C.UTF-8",
    `PATH=${pathEnv}`,
    ...(opts.usePrivateRuntimeDir === true ? [`XDG_RUNTIME_DIR=${runtimeDir}`] : []),
  ];
  const innerSh =
    opts.usePrivateRuntimeDir === true
      ? 'mkdir -p -m 0700 "$XDG_RUNTIME_DIR" && cd "$HOME" && eval "$1"'
      : 'cd "$HOME" && eval "$1"';
  const sudoCmd = [
    "sudo",
    "-n",
    "-u",
    opts.aiUser,
    "env",
    "-i",
    ...envPairs.map(shellQuote),
    "sh",
    "-c",
    shellQuote(innerSh),
    "_",
  ].join(" ");
  if (opts.remoteHost !== undefined) {
    return `ssh -o BatchMode=yes ${shellQuote(opts.remoteHost)} ${sudoCmd}`;
  }
  return sudoCmd;
}

export function buildHcMachineAddArgv(opts: HcMachineAddOptions): readonly string[] {
  if (!isValidMachineName(opts.machineName)) {
    throw new Error(`Invalid machine name: ${opts.machineName}`);
  }
  const via = buildHardenedHerdrViaCommand(opts);
  return [
    "machine",
    "add",
    "--name",
    opts.machineName,
    ...(opts.hcSession !== undefined ? ["--session", opts.hcSession] : []),
    "--via",
    via,
  ];
}

/**
 * POSIX shim placed at `~/.local/bin/git` inside the AI account.
 * Intercepts `git push` (including after leading global flags like `-C`/`-c`)
 * and forwards it to `orca push --from-git -- ...`; passes all other git
 * subcommands directly to the trusted system git binary.
 */
export function renderAiAccountGitShimScript(realGitPath = "/usr/bin/git"): string {
  return [
    "#!/bin/sh",
    "# orca-board AI account git shim: routes git push to orca front-gate.",
    "set -eu",
    `REAL_GIT=${shellQuote(realGitPath)}`,
    'i=1',
    'total=$#',
    'subcmd=""',
    'while [ "$i" -le "$total" ]; do',
    '  eval "arg=\\${$i}"',
    '  case "$arg" in',
    "    -C|-c|--git-dir|--work-tree|--namespace|--super-prefix|--config-env)",
    '      i=$((i + 2))',
    "      continue ;;",
    "    --git-dir=*|--work-tree=*|--namespace=*|--super-prefix=*|--config-env=*|-*)",
    '      i=$((i + 1))',
    "      continue ;;",
    "    *)",
    '      subcmd="$arg"',
    "      break ;;",
    "  esac",
    "done",
    'if [ "$subcmd" = "push" ]; then',
    '  exec orca push --from-git -- "$@"',
    "fi",
    'exec "$REAL_GIT" "$@"',
    "",
  ].join("\n");
}

/**
 * POSIX shim placed at `~/.local/bin/gh` inside the AI account.
 * Routes all `gh` invocations to `orca gh -- ...`, which enforces the ADR 0018
 * allowlist and forwards through the backend front-gate.
 */
export function renderAiAccountGhShimScript(): string {
  return [
    "#!/bin/sh",
    "# orca-board AI account gh shim: routes allowlisted gh operations to front-gate.",
    "set -eu",
    'exec orca gh -- "$@"',
    "",
  ].join("\n");
}

function renderAiClaudeAndConfigLines(parsedUrl: ParsedOrcaUrl): readonly string[] {
  const tomlLines = parsedUrl.isLoopbackIpv4
    ? ["[server]", 'host = "127.0.0.1"', `port = ${String(parsedUrl.port)}`]
    : [`# Remote front-gate configured via front-gate.env (${parsedUrl.origin})`];
  return [
    "# 2. Configure Claude Code inside AI account: disable telemetry and bwrap sandbox (ADR 0018 / #95)",
    'cat <<\'ORCA_CLAUDE_SETTINGS_EOF\' > "$HOME/.claude/settings.json"',
    JSON.stringify(
      {
        sandbox: { enabled: false },
        env: {
          DISABLE_TELEMETRY: "1",
          DISABLE_ERROR_REPORTING: "1",
          CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
          DISABLE_FEEDBACK_COMMAND: "1",
          DO_NOT_TRACK: "1",
        },
      },
      null,
      2,
    ),
    "ORCA_CLAUDE_SETTINGS_EOF",
    'chmod 0600 "$HOME/.claude/settings.json"',
    "",
    "# 3. Configure default backend URL and port for front-gate CLI calls",
    'cat <<\'ORCA_AI_CFG_EOF\' > "$HOME/.config/orca-board/config.toml"',
    ...tomlLines,
    "ORCA_AI_CFG_EOF",
    'chmod 0600 "$HOME/.config/orca-board/config.toml"',
    `printf 'export ORCA_URL=%s\\n' ${shellQuote(parsedUrl.origin)} > "$HOME/.config/orca-board/front-gate.env"`,
    'chmod 0600 "$HOME/.config/orca-board/front-gate.env"',
  ];
}

function renderAiToolchainVerifyLines(): readonly string[] {
  return [
    "",
    "# 5. Verify required public toolchains are installed in AI account ~/.local/bin",
    "for tool in hc node pnpm gitleaks claude agy; do",
    '  if command -v "$tool" >/dev/null 2>&1; then',
    '    echo "ok: $tool -> $(command -v "$tool")"',
    "  else",
    '    echo "missing: $tool (install inside $HOME/.local/bin from official public channel)"',
    "  fi",
    "done",
    'echo "AI account provisioning complete. Remember to sign in to Claude and agy inside this account."',
    "",
  ];
}

/**
 * Renders the non-privileged provisioning script executed inside the AI account
 * to install public toolchains, disable Claude bwrap sandbox + telemetry,
 * configure git noreply identity, install only public/built-in skills (never
 * copying owner's global skills), and install the `~/.local/bin/git` and `gh` shims.
 */
export function renderAiAccountProvisionScript(
  opts: AiAccountProvisionOptions,
): string {
  if (!isValidLinuxUsername(opts.aiUser)) {
    throw new Error(`Invalid AI account username: ${opts.aiUser}`);
  }
  if (opts.gitNoreplyEmail !== undefined && !isValidGithubNoreplyEmail(opts.gitNoreplyEmail)) {
    throw new Error("gitNoreplyEmail must match <id>+<login>@users.noreply.github.com");
  }
  const parsedUrl = parseValidOrcaUrl(opts.orcaUrl);
  if (parsedUrl === null) {
    throw new Error("Invalid orcaUrl: must be a single-line http:// or https:// URL without quotes or control characters");
  }
  const gitShim = renderAiAccountGitShimScript();
  const ghShim = renderAiAccountGhShimScript();
  const lines = [
    "#!/usr/bin/env bash",
    "# orca-board AI account user-space provisioning script (ADR 0018).",
    "# Runs strictly as the AI account (no sudo, never reads owner home or skills).",
    "set -euo pipefail",
    "",
    'mkdir -p -m 0700 "$HOME/.local/bin" "$HOME/.claude" "$HOME/.config/orca-board"',
    'export PATH="$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin"',
    "",
    "# 1. Install AI-account git push shim and gh front-gate shim",
    'cat <<\'ORCA_GIT_SHIM_EOF\' > "$HOME/.local/bin/git"',
    gitShim.trimEnd(),
    "ORCA_GIT_SHIM_EOF",
    'chmod 0755 "$HOME/.local/bin/git"',
    "",
    'cat <<\'ORCA_GH_SHIM_EOF\' > "$HOME/.local/bin/gh"',
    ghShim.trimEnd(),
    "ORCA_GH_SHIM_EOF",
    'chmod 0755 "$HOME/.local/bin/gh"',
    "",
    ...renderAiClaudeAndConfigLines(parsedUrl),
  ];

  if (opts.gitUserName !== undefined && opts.gitNoreplyEmail !== undefined) {
    lines.push(
      "",
      "# 4. Configure git noreply author identity (ADR 0018)",
      `/usr/bin/git config --global user.name ${shellQuote(opts.gitUserName)}`,
      `/usr/bin/git config --global user.email ${shellQuote(opts.gitNoreplyEmail)}`,
    );
  }
  lines.push(...renderAiToolchainVerifyLines());
  return lines.join("\n");
}
