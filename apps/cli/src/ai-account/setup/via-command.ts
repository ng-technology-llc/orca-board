import { CONFIG_FILE_NAME, formatRemoteDefaultPath } from "@orca-board/host-runtime";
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
    const remoteWrapper =
      String.raw`s=$(printf "%sx" "$2" | sed "s/'/'\\\\''/g"); exec ssh -o BatchMode=yes ` +
      `${shellQuote(opts.remoteHost)} "$1 '\${s%x}'"`;
    return `sh -c ${shellQuote(remoteWrapper)} _ ${shellQuote(sudoCmd)}`;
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
 * Delegates all `git` invocations to `orca git`, which parses and classifies
 * arguments via `@orca-board/outbound-args`, resolves local aliases, routes
 * validated pushes through the front-gate, and passes safe read/local commands
 * to the trusted system git binary.
 */
export function renderAiAccountGitShimScript(realGitPath = "/usr/bin/git"): string {
  return [
    "#!/bin/sh",
    "# orca-board AI account git shim: routes git through orca front-gate classifier.",
    "set -eu",
    `exec orca git --real-git ${shellQuote(realGitPath)} -- "$@"`,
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

const REMOTE_AI_CONFIG_DIR = formatRemoteDefaultPath("config");
const REMOTE_AI_CONFIG_FILE = formatRemoteDefaultPath("config", {
  subpaths: [CONFIG_FILE_NAME],
});
const REMOTE_AI_FRONT_GATE_ENV_FILE = formatRemoteDefaultPath("config", {
  subpaths: ["front-gate.env"],
});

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
    `cat <<'ORCA_AI_CFG_EOF' > "${REMOTE_AI_CONFIG_FILE}"`,
    ...tomlLines,
    "ORCA_AI_CFG_EOF",
    `chmod 0600 "${REMOTE_AI_CONFIG_FILE}"`,
    `printf 'export ORCA_URL=%s\\n' ${shellQuote(parsedUrl.origin)} > "${REMOTE_AI_FRONT_GATE_ENV_FILE}"`,
    `chmod 0600 "${REMOTE_AI_FRONT_GATE_ENV_FILE}"`,
  ];
}

function renderAiToolchainPreflightLines(): readonly string[] {
  return [
    "# 0. Verify orca CLI and required public toolchains are present and runnable before installing shims",
    'MISSING_TOOLS=()',
    "for tool in orca hc node pnpm gitleaks claude agy; do",
    '  if command -v "$tool" >/dev/null 2>&1; then',
    '    echo "ok: $tool -> $(command -v "$tool")"',
    "  else",
    '    MISSING_TOOLS+=("$tool")',
    "  fi",
    "done",
    'if [ "${#MISSING_TOOLS[@]}" -gt 0 ]; then',
    '  echo "Missing required tools in AI account PATH: ${MISSING_TOOLS[*]}" >&2',
    '  echo "Install them inside $HOME/.local/bin before re-running this provisioning script." >&2',
    "  exit 1",
    "fi",
    "if ! orca --version >/dev/null 2>&1; then",
    '  echo "orca CLI found in PATH but failed to execute orca --version." >&2',
    "  exit 1",
    "fi",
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
    'export PATH="$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin"',
    "",
    ...renderAiToolchainPreflightLines(),
    "",
    `mkdir -p -m 0700 "$HOME/.local/bin" "$HOME/.claude" "${REMOTE_AI_CONFIG_DIR}"`,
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
  lines.push(
    "",
    'echo "AI account provisioning complete. Remember to sign in to Claude and agy inside this account."',
    "",
  );
  return lines.join("\n");
}
