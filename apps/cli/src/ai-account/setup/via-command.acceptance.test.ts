// #194 验收预写：第 3 条。发到 AI 账号执行的脚本（via-command.ts 生成的开通脚本和 hc --via 命令）在默认环境下跟改之前逐字一样。
// 期望值是开工前在主干上用同样的命令和替身平台生成后原样存下的；不碰本机 sudo / hc。
import { parseJson } from "@orca-board/contract";
import { expect, it } from "vitest";
import { z } from "zod";
import {
  CLI_EXIT_CODES,
  createDefaultCliDeps,
  createDefaultServicePlatformAdapter,
  runOrcaCli,
} from "../../index.ts";

const OUTPUT_DIR = "/orca-acceptance/setup-out";

const EXPECTED_PROVISION_SCRIPT = [
  "#!/usr/bin/env bash",
  "# orca-board AI account user-space provisioning script (ADR 0018).",
  "# Runs strictly as the AI account (no sudo, never reads owner home or skills).",
  "set -euo pipefail",
  "",
  "export PATH=\"$HOME/.local/bin:/usr/local/bin:/usr/bin:/bin\"",
  "",
  "# 0. Verify orca CLI and required public toolchains are present and runnable before installing shims",
  "MISSING_TOOLS=()",
  "for tool in orca hc node pnpm gitleaks claude agy; do",
  "  if command -v \"$tool\" >/dev/null 2>&1; then",
  "    echo \"ok: $tool -> $(command -v \"$tool\")\"",
  "  else",
  "    MISSING_TOOLS+=(\"$tool\")",
  "  fi",
  "done",
  "if [ \"${#MISSING_TOOLS[@]}\" -gt 0 ]; then",
  "  echo \"Missing required tools in AI account PATH: ${MISSING_TOOLS[*]}\" >&2",
  "  echo \"Install them inside $HOME/.local/bin before re-running this provisioning script.\" >&2",
  "  exit 1",
  "fi",
  "if ! orca --version >/dev/null 2>&1; then",
  "  echo \"orca CLI found in PATH but failed to execute orca --version.\" >&2",
  "  exit 1",
  "fi",
  "",
  "mkdir -p -m 0700 \"$HOME/.local/bin\" \"$HOME/.claude\" \"$HOME/.config/orca-board\"",
  "",
  "# 1. Install AI-account git push shim and gh front-gate shim",
  "cat <<'ORCA_GIT_SHIM_EOF' > \"$HOME/.local/bin/git\"",
  "#!/bin/sh",
  "# orca-board AI account git shim: routes git through orca front-gate classifier.",
  "set -eu",
  "exec orca git --real-git '/usr/bin/git' -- \"$@\"",
  "ORCA_GIT_SHIM_EOF",
  "chmod 0755 \"$HOME/.local/bin/git\"",
  "",
  "cat <<'ORCA_GH_SHIM_EOF' > \"$HOME/.local/bin/gh\"",
  "#!/bin/sh",
  "# orca-board AI account gh shim: routes allowlisted gh operations to front-gate.",
  "set -eu",
  "exec orca gh -- \"$@\"",
  "ORCA_GH_SHIM_EOF",
  "chmod 0755 \"$HOME/.local/bin/gh\"",
  "",
  "# 2. Configure Claude Code inside AI account: disable telemetry and bwrap sandbox (ADR 0018 / #95)",
  "cat <<'ORCA_CLAUDE_SETTINGS_EOF' > \"$HOME/.claude/settings.json\"",
  "{",
  "  \"sandbox\": {",
  "    \"enabled\": false",
  "  },",
  "  \"env\": {",
  "    \"DISABLE_TELEMETRY\": \"1\",",
  "    \"DISABLE_ERROR_REPORTING\": \"1\",",
  "    \"CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC\": \"1\",",
  "    \"DISABLE_FEEDBACK_COMMAND\": \"1\",",
  "    \"DO_NOT_TRACK\": \"1\"",
  "  }",
  "}",
  "ORCA_CLAUDE_SETTINGS_EOF",
  "chmod 0600 \"$HOME/.claude/settings.json\"",
  "",
  "# 3. Configure default backend URL and port for front-gate CLI calls",
  "cat <<'ORCA_AI_CFG_EOF' > \"$HOME/.config/orca-board/config.toml\"",
  "[server]",
  "host = \"127.0.0.1\"",
  "port = 47821",
  "ORCA_AI_CFG_EOF",
  "chmod 0600 \"$HOME/.config/orca-board/config.toml\"",
  "printf 'export ORCA_URL=%s\\n' 'http://127.0.0.1:47821' > \"$HOME/.config/orca-board/front-gate.env\"",
  "chmod 0600 \"$HOME/.config/orca-board/front-gate.env\"",
  "",
  "echo \"AI account provisioning complete. Remember to sign in to Claude and agy inside this account.\"",
  "",
].join("\n");

const EXPECTED_VIA_COMMAND = "sudo -n -u orca-ai env -i 'HOME=/home/orca-ai' 'USER=orca-ai' 'LOGNAME=orca-ai' 'LANG=C.UTF-8' 'PATH=/home/orca-ai/.local/bin:/usr/local/bin:/usr/bin:/bin' sh -c 'cd \"$HOME\" && eval \"$1\"' _";

const EXPECTED_HC_ADD_COMMAND: readonly string[] = ["hc","machine","add","--name","ai-box","--via","sudo -n -u orca-ai env -i 'HOME=/home/orca-ai' 'USER=orca-ai' 'LOGNAME=orca-ai' 'LANG=C.UTF-8' 'PATH=/home/orca-ai/.local/bin:/usr/local/bin:/usr/bin:/bin' sh -c 'cd \"$HOME\" && eval \"$1\"' _"];

const SetupOutputSchema = z.object({
  provisionScriptPath: z.string(),
  herdrViaCommand: z.string(),
  herdrAddCommand: z.array(z.string()),
});

async function runDefaultSetup(): Promise<{
  readonly exitCode: number;
  readonly stdout: string;
  readonly files: ReadonlyMap<string, string>;
}> {
  const files = new Map<string, string>();
  const adapter = createDefaultServicePlatformAdapter({
    platform: "linux",
    writeFileAtomic: (filePath, content) => {
      files.set(filePath, content);
      return Promise.resolve();
    },
    runCommand: () => Promise.reject(new Error("setup without --connect must not run commands")),
  });
  let stdout = "";
  const deps = createDefaultCliDeps({
    env: { HOME: "/orca-acceptance/home", PATH: "/usr/bin:/bin", USER: "owner1" },
    writeStdout: (text) => {
      stdout += text;
    },
    writeStderr: () => undefined,
    serviceAdapter: adapter,
  });
  const exitCode = await runOrcaCli(
    ["setup", "--ai-user", "orca-ai", "--owner-user", "owner1", "--machine-name", "ai-box", "--output-dir", OUTPUT_DIR],
    deps,
  );
  return { exitCode, stdout, files };
}

it("第 3 条（主干已绿，防回退）：默认环境下生成的 AI 账号开通脚本跟改之前逐字一样", async () => {
  const out = await runDefaultSetup();
  expect(out.exitCode).toBe(CLI_EXIT_CODES.OK);
  const parsed = parseJson(out.stdout, SetupOutputSchema);
  expect(out.files.get(parsed.provisionScriptPath)).toBe(EXPECTED_PROVISION_SCRIPT);
});

it("第 3 条（主干已绿，防回退）：默认环境下生成的远端执行命令（hc machine add --via）跟改之前逐字一样", async () => {
  const out = await runDefaultSetup();
  expect(out.exitCode).toBe(CLI_EXIT_CODES.OK);
  const parsed = parseJson(out.stdout, SetupOutputSchema);
  expect(parsed.herdrViaCommand).toBe(EXPECTED_VIA_COMMAND);
  expect(parsed.herdrAddCommand).toEqual(EXPECTED_HC_ADD_COMMAND);
});
