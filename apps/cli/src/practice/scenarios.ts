import type { OriginalXdgPaths } from "./paths.ts";
import {
  ALL_PRACTICE_SCENARIOS,
  PRACTICE_UNREPRODUCIBLE_NOTES,
} from "./scenario-catalog.ts";
import type {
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
  readonly originalXdg: OriginalXdgPaths;
  readonly orcaHome: string;
  readonly authStubBaseUrl: string | null;
}

function buildClaudeLaunchArgs(
  spec: PracticeScenarioSpec,
  baseEnvPairs: readonly string[],
  authStubBaseUrl: string | null,
): readonly string[] {
  const envPairs = [...baseEnvPairs];
  const cliArgs: string[] = [];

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
  spec: PracticeScenarioSpec,
  baseEnvPairs: readonly string[],
): readonly string[] {
  const envPairs = [...baseEnvPairs];
  const cliArgs: string[] = [];

  if (spec.scenarioKind === "unreported") {
    envPairs.push("AGY_CLI_OSC7501=off");
  } else {
    envPairs.push("AGY_CLI_OSC7501=on");
  }
  if (spec.scenarioKind === "error") {
    envPairs.push(
      `HTTPS_PROXY=${BROKEN_PROXY_URL}`,
      `HTTP_PROXY=${BROKEN_PROXY_URL}`,
      "NO_PROXY=",
    );
  }
  if (spec.scenarioKind === "working") {
    cliArgs.push("--dangerously-skip-permissions");
  }
  return ["env", ...envPairs, "agy", ...cliArgs];
}

export function buildScenarioLaunchArgv(
  options: BuildLaunchCommandOptions,
): readonly string[] {
  const baseEnvPairs = [
    `XDG_CONFIG_HOME=${options.originalXdg.configHome}`,
    `XDG_DATA_HOME=${options.originalXdg.dataHome}`,
    `XDG_STATE_HOME=${options.originalXdg.stateHome}`,
    `ORCA_HOME=${options.orcaHome}`,
  ];
  return options.spec.provider === "claude_code"
    ? buildClaudeLaunchArgs(options.spec, baseEnvPairs, options.authStubBaseUrl)
    : buildAgyLaunchArgs(options.spec, baseEnvPairs);
}
