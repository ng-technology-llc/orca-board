import {
  ORCA_HOME_ENV,
  XDG_CONFIG_HOME_ENV,
  XDG_DATA_HOME_ENV,
  XDG_STATE_HOME_ENV,
} from "@orca-board/host-runtime";
import {
  ALL_PRACTICE_SCENARIOS,
  PRACTICE_UNREPRODUCIBLE_NOTES,
} from "./scenario-catalog.ts";
import type {
  PracticeIsolationEnv,
  PracticeProvider,
  PracticeScenarioKind,
  PracticeScenarioSpec,
  PracticeWorkspaces,
  PracticeWorkspaceKey,
} from "./types.ts";

export { ALL_PRACTICE_SCENARIOS, PRACTICE_UNREPRODUCIBLE_NOTES };

const INVALID_CLAUDE_MODEL = "nonexistent-practice-model-000";
const BROKEN_PROXY_URL = "http://127.0.0.1:1";

export function selectPracticeScenarios(filter: {
  readonly providers?: readonly PracticeProvider[];
  readonly scenarioKinds?: readonly PracticeScenarioKind[];
}): readonly PracticeScenarioSpec[] {
  const providerSet =
    filter.providers !== undefined && filter.providers.length > 0
      ? new Set(filter.providers)
      : null;
  const kindSet =
    filter.scenarioKinds !== undefined && filter.scenarioKinds.length > 0
      ? new Set(filter.scenarioKinds)
      : null;
  return ALL_PRACTICE_SCENARIOS.filter((spec) => {
    if (providerSet !== null && !providerSet.has(spec.provider)) {
      return false;
    }
    if (kindSet !== null && !kindSet.has(spec.scenarioKind)) {
      return false;
    }
    return true;
  });
}

export function resolveWorkspaceCwd(
  workspaces: PracticeWorkspaces,
  key: PracticeWorkspaceKey,
): string {
  switch (key) {
    case "repo":
      return workspaces.repoDir;
    case "worktree":
      return workspaces.worktreeDir;
    case "outside":
      return workspaces.outsideDir;
  }
}

export function resolveExpectedProjectName(
  workspaces: PracticeWorkspaces,
  key: PracticeWorkspaceKey,
): string {
  return key === "outside"
    ? workspaces.outsideProjectName
    : workspaces.repoProjectName;
}

export interface BuildLaunchCommandOptions {
  readonly spec: PracticeScenarioSpec;
  readonly isolation: PracticeIsolationEnv;
  readonly cwd: string;
  readonly originalXdgDataHome: string;
  readonly authStubBaseUrl: string | null;
}

function buildClaudeLaunchArgs(
  options: BuildLaunchCommandOptions,
): readonly string[] {
  const { spec, isolation, authStubBaseUrl } = options;
  const envPairs = [
    `${XDG_CONFIG_HOME_ENV}=${isolation.aiXdgConfigHome}`,
    `${XDG_DATA_HOME_ENV}=${isolation.aiXdgDataHome}`,
    `${XDG_STATE_HOME_ENV}=${isolation.aiXdgStateHome}`,
    `${ORCA_HOME_ENV}=${isolation.orcaHome}`,
    "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1",
  ];
  const cliArgs = [
    "--safe-mode",
    "--setting-sources",
    "",
    "--strict-mcp-config",
  ];

  if (spec.scenarioKind === "unreported") {
    envPairs.push("CLAUDE_CODE_DISABLE_TERMINAL_TITLE=1");
  }
  if (spec.scenarioKind === "waiting_login") {
    if (authStubBaseUrl === null) {
      throw new Error("claude waiting_login scenario requires an authStubBaseUrl.");
    }
    envPairs.push(`ANTHROPIC_BASE_URL=${authStubBaseUrl}`);
  }
  if (spec.scenarioKind === "working") {
    cliArgs.push("--allowedTools", "Bash(sleep *)");
  } else if (spec.scenarioKind === "waiting_approval") {
    cliArgs.push(
      "--permission-mode",
      "default",
      "--settings",
      '{"permissions":{"defaultMode":"default"}}',
    );
  } else if (spec.scenarioKind === "error") {
    cliArgs.push("--model", INVALID_CLAUDE_MODEL);
  }
  return ["env", ...envPairs, "claude", ...cliArgs];
}

function buildAgyLaunchArgs(
  options: BuildLaunchCommandOptions,
): readonly string[] {
  const { spec, isolation, cwd, originalXdgDataHome } = options;
  const envPairs = [
    `${XDG_CONFIG_HOME_ENV}=${isolation.aiXdgConfigHome}`,
    `${XDG_DATA_HOME_ENV}=${originalXdgDataHome}`,
    `${XDG_STATE_HOME_ENV}=${isolation.aiXdgStateHome}`,
    `${ORCA_HOME_ENV}=${isolation.orcaHome}`,
    spec.scenarioKind === "unreported"
      ? "AGY_CLI_OSC7501=off"
      : "AGY_CLI_OSC7501=on",
  ];
  const sessionSettings = JSON.stringify({ trustedWorkspaces: [cwd] });
  const cliArgs = ["--settings", sessionSettings];

  if (spec.scenarioKind === "error") {
    envPairs.push(
      `HTTPS_PROXY=${BROKEN_PROXY_URL}`,
      `HTTP_PROXY=${BROKEN_PROXY_URL}`,
      "NO_PROXY=",
    );
  }
  if (spec.scenarioKind === "working") {
    cliArgs.push("--dangerously-skip-permissions");
  } else if (spec.scenarioKind === "waiting_approval") {
    cliArgs.push("--mode", "plan");
  }
  return ["env", ...envPairs, "agy", ...cliArgs];
}

export function buildScenarioLaunchArgv(
  options: BuildLaunchCommandOptions,
): readonly string[] {
  return options.spec.provider === "claude_code"
    ? buildClaudeLaunchArgs(options)
    : buildAgyLaunchArgs(options);
}
