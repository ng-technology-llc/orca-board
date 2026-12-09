import { join, sep } from "node:path";

const EXPECTED_VITEST_PROJECT_NAMES: readonly string[] = [
  "e2e",
  "integration",
  "unit",
];

interface InspectedVitestProject {
  readonly name: string;
  readonly setupFiles: readonly string[];
}

export interface VitestIsolationConfigSnapshot {
  readonly repoRoot: string;
  readonly rootGlobalSetup: readonly string[];
  readonly projects: readonly InspectedVitestProject[];
}

export interface VitestIsolationConfigCheckResult {
  readonly ok: boolean;
  readonly violations: readonly string[];
}

function filterTestingRunnerFiles(
  files: readonly string[],
  repoRoot: string,
): readonly string[] {
  const testingDir = `${join(repoRoot, "tools", "testing")}${sep}`;
  return [...files].filter((file) => file.startsWith(testingDir)).sort();
}

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function checkProjectNames(
  projects: readonly InspectedVitestProject[],
  violations: string[],
): void {
  const actualNames = projects.map((project) => project.name).sort();
  if (!arraysEqual(actualNames, EXPECTED_VITEST_PROJECT_NAMES)) {
    violations.push(
      `Expected exact Vitest projects [${EXPECTED_VITEST_PROJECT_NAMES.join(", ")}], got [${actualNames.join(", ")}].`,
    );
  }
}

function checkProjectSetupFiles(
  projects: readonly InspectedVitestProject[],
  repoRoot: string,
  violations: string[],
): void {
  const sorted = [...projects].sort((a, b) => a.name.localeCompare(b.name));
  let expectedSetup: readonly string[] | null = null;
  for (const project of sorted) {
    const runnerSetupFiles = filterTestingRunnerFiles(project.setupFiles, repoRoot);
    if (runnerSetupFiles.length === 0) {
      violations.push(
        `Project "${project.name}" is missing isolation setupFiles under tools/testing/.`,
      );
      continue;
    }
    if (expectedSetup === null) {
      expectedSetup = runnerSetupFiles;
    } else if (!arraysEqual(runnerSetupFiles, expectedSetup)) {
      violations.push(
        `Project "${project.name}" setupFiles [${runnerSetupFiles.join(", ")}] diverge from [${expectedSetup.join(", ")}].`,
      );
    }
  }
}

export function checkVitestIsolationConfig(
  snapshot: VitestIsolationConfigSnapshot,
): VitestIsolationConfigCheckResult {
  const violations: string[] = [];
  const rootGlobalSetup = filterTestingRunnerFiles(snapshot.rootGlobalSetup, snapshot.repoRoot);
  if (rootGlobalSetup.length === 0) {
    violations.push("Root Vitest config is missing isolation globalSetup under tools/testing/.");
  }
  checkProjectNames(snapshot.projects, violations);
  checkProjectSetupFiles(snapshot.projects, snapshot.repoRoot, violations);
  return {
    ok: violations.length === 0,
    violations,
  };
}
