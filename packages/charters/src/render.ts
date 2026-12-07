import type { RoleKind } from "@orca-board/contract";
import { resolveRoleCharterBundle } from "./defaults.ts";
import { getRoleToolPolicy } from "./policies.ts";
import type {
  RenderRoleAssetsInput,
  RenderedRoleLaunchAssets,
} from "./types.ts";

const AGY_EMBEDDED_EFFORT_PATTERN =
  /(?:\((?:minimal|low|medium|high|max)\)|(?:^|[-_\s])(?:minimal|low|medium|high|max))$/iu;

export const AGY_ROLE_DIR_PREFIX = "zzzz-orca-role-";

export const CLAUDE_ROLE_DIR_PREFIX = "orca-role-";

export const CLAUDE_NO_TELEMETRY_ENV: Readonly<Record<string, string>> = {
  DISABLE_TELEMETRY: "1",
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
};

export function buildRoleAgentName(role: RoleKind): string {
  return `orca-${role.replaceAll("_", "-")}`;
}

/**
 * Spike #108 verified that passing `--effort` alongside an agy model label
 * that already encodes its effort tier (e.g. "Gemini 4 Neon (High)") fails.
 */
export function hasEmbeddedAgyEffortTier(model: string): boolean {
  return AGY_EMBEDDED_EFFORT_PATTERN.test(model.trim());
}

function yamlString(value: string): string {
  return JSON.stringify(value);
}

function formatYamlStringList(key: string, items: readonly string[]): string {
  if (items.length === 0) {
    return `${key}: []`;
  }
  return `${key}:\n${items.map((item) => `  - ${yamlString(item)}`).join("\n")}`;
}

function buildCombinedPromptBody(commonRules: string, roleCharter: string): string {
  return `${commonRules}\n\n${roleCharter}\n`;
}

function buildAgentMarkdown(params: {
  readonly agentName: string;
  readonly description: string;
  readonly tools: readonly string[];
  readonly disallowedTools?: readonly string[];
  readonly commonRules: string;
  readonly roleCharter: string;
}): string {
  const disallowed = params.disallowedTools ?? [];
  const frontmatter = [
    "---",
    `name: ${yamlString(params.agentName)}`,
    `description: ${yamlString(params.description)}`,
    formatYamlStringList("tools", params.tools),
    ...(disallowed.length > 0 ? [formatYamlStringList("disallowedTools", disallowed)] : []),
    "---",
  ].join("\n");
  return `${frontmatter}\n\n${buildCombinedPromptBody(params.commonRules, params.roleCharter)}`;
}

function renderClaudeRoleAssets(
  input: RenderRoleAssetsInput,
): RenderedRoleLaunchAssets {
  const policy = getRoleToolPolicy(input.role);
  const bundle = resolveRoleCharterBundle(input.role, input.charter);
  const agentName = buildRoleAgentName(input.role);
  const agentFileContent = buildAgentMarkdown({
    agentName,
    description: policy.description,
    tools: policy.claude.tools,
    disallowedTools: policy.claude.disallowedTools,
    commonRules: bundle.commonRules,
    roleCharter: bundle.roleCharter,
  });
  const settingsObj: Record<string, unknown> = {
    permissions: {
      allow: [...policy.claude.allow],
      deny: [...policy.claude.deny],
    },
    ...(input.claudeHooks !== undefined ? { hooks: input.claudeHooks } : {}),
  };
  const cliArgs: string[] = [
    "--add-dir",
    input.roleDirPath,
    "--agent",
    agentName,
    "--model",
    input.model,
    ...(input.effort !== undefined ? ["--effort", input.effort] : []),
    "--permission-mode",
    policy.claude.permissionMode,
    "--settings",
    input.settingsFilePath,
  ];
  return {
    provider: "claude_code",
    agentName,
    files: [
      {
        relativePath: `.claude/agents/${agentName}.md`,
        content: agentFileContent,
        mode: 0o600,
      },
    ],
    settingsJson: `${JSON.stringify(settingsObj, null, 2)}\n`,
    cliArgs,
    providerEnv: CLAUDE_NO_TELEMETRY_ENV,
  };
}

function renderAgyRoleAssets(
  input: RenderRoleAssetsInput,
): RenderedRoleLaunchAssets {
  const policy = getRoleToolPolicy(input.role);
  const bundle = resolveRoleCharterBundle(input.role, input.charter);
  const agentName = buildRoleAgentName(input.role);
  const agentFileContent = buildAgentMarkdown({
    agentName,
    description: policy.description,
    tools: policy.agy.tools,
    commonRules: bundle.commonRules,
    roleCharter: bundle.roleCharter,
  });
  // Spike #108: never emit deprecated `enableTelemetry` in agy --settings.
  const settingsObj: Record<string, unknown> = {
    permissions: {
      allow: [...policy.agy.allow],
      deny: [...policy.agy.deny],
    },
    agentMode: policy.agy.agentMode,
    toolPermission: policy.agy.toolPermission,
    enableTerminalSandbox: false,
    trustedWorkspaces: [input.cwd],
    ...(input.agyHooks !== undefined ? { hooks: input.agyHooks } : {}),
  };
  const effortArg =
    input.effort !== undefined && !hasEmbeddedAgyEffortTier(input.model)
      ? ["--effort", input.effort]
      : [];
  const cliArgs: string[] = [
    "--add-dir",
    input.roleDirPath,
    "--agent",
    agentName,
    "--model",
    input.model,
    ...effortArg,
    "--settings",
    input.settingsFilePath,
    ...(input.logFilePath !== undefined ? ["--log-file", input.logFilePath] : []),
  ];
  return {
    provider: "agy",
    agentName,
    files: [
      {
        relativePath: `.agents/agents/${agentName}/agent.md`,
        content: agentFileContent,
        mode: 0o600,
      },
    ],
    settingsJson: `${JSON.stringify(settingsObj, null, 2)}\n`,
    cliArgs,
    providerEnv: {},
  };
}

export function renderRoleLaunchAssets(
  input: RenderRoleAssetsInput,
): RenderedRoleLaunchAssets {
  return input.provider === "claude_code"
    ? renderClaudeRoleAssets(input)
    : renderAgyRoleAssets(input);
}
