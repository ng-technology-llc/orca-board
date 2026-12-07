import { chmod, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { parseJson } from "@orca-board/contract";
import { runSingleScenario } from "./driver-loop.ts";
import { buildNotLaunchedSummary, buildObservedSummary } from "./evaluator.ts";
import { createPracticeFixture } from "./fixture.ts";
import { buildPracticeEnvScript } from "./format.ts";
import type { LoopbackAuthStub, PracticeHcDriver } from "./hc-driver.ts";
import {
  assertPracticeDirSafeToModify,
  assertPracticeRootOutsideRepo,
  buildPracticeIsolationEnv,
  getEnvScriptPath,
  getManifestPath,
  getMarkerPath,
  resolveOriginalXdgDataHome,
} from "./paths.ts";
import {
  PRACTICE_UNREPRODUCIBLE_NOTES,
  resolveExpectedProjectName,
  resolveWorkspaceCwd,
  selectPracticeScenarios,
} from "./scenarios.ts";
import {
  PracticeManifestSchema,
  type PracticeIsolationEnv,
  type PracticeManifest,
  type PracticeProvider,
  type PracticeScenarioKind,
  type PracticeScenarioSpec,
  type PracticeTerminalRecord,
  type PracticeWorkspaces,
} from "./types.ts";

const DEFAULT_POLL_INTERVAL_MS = 400;
const DEFAULT_CONCURRENCY = 5;

export interface PracticeUpOptions {
  readonly rootDir: string;
  readonly providers?: readonly PracticeProvider[];
  readonly scenarioKinds?: readonly PracticeScenarioKind[];
  readonly launch?: boolean;
  readonly timeoutMs?: number;
  readonly pollIntervalMs?: number;
  readonly concurrency?: number;
  readonly runId?: string;
  readonly sourceEnv?: Readonly<Record<string, string | undefined>>;
  readonly homeDir: string;
  readonly driver: PracticeHcDriver;
  readonly pathExists?: (candidate: string) => boolean;
  readonly createFixture?: (opts: {
    readonly rootDir: string;
    readonly runId?: string;
  }) => Promise<PracticeWorkspaces>;
}

export interface PracticeDownOptions {
  readonly rootDir: string;
  readonly driver: PracticeHcDriver;
  readonly pathExists?: (candidate: string) => boolean;
}

export interface PracticeDownResult {
  readonly rootDir: string;
  readonly hcSession: string;
  readonly serverStopped: boolean;
  readonly serverDetail: string;
  readonly purgedClaudeDirs: readonly string[];
  readonly removedDir: boolean;
}

export interface PracticeStatusOptions {
  readonly rootDir: string;
  readonly driver: PracticeHcDriver;
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  for (let start = 0; start < items.length; start += limit) {
    const batch = items.slice(start, start + limit);
    const batchOut = await Promise.all(batch.map(worker));
    results.push(...batchOut);
  }
  return results;
}

async function prepareIsolationDirs(isolation: PracticeIsolationEnv): Promise<void> {
  for (const dir of [
    isolation.rootDir, isolation.orcaHome, isolation.hcXdgConfigHome,
    isolation.hcXdgDataHome, isolation.hcXdgStateHome, isolation.hcXdgRuntimeDir,
    isolation.aiXdgConfigHome, isolation.aiXdgDataHome, isolation.aiXdgStateHome,
  ]) {
    await mkdir(dir, { recursive: true });
  }
  await chmod(isolation.hcXdgRuntimeDir, 0o700);
  await writeFile(
    getMarkerPath(isolation.rootDir),
    `${JSON.stringify({ marker: "orca-board-practice", schemaVersion: 1 })}\n`,
    "utf8",
  );
}

async function tryReadExistingManifest(
  rootDir: string,
): Promise<PracticeManifest | null> {
  try {
    const raw = await readFile(getManifestPath(rootDir), "utf8");
    return parseJson(raw, PracticeManifestSchema);
  } catch (err: unknown) {
    if (err instanceof Error && "code" in err && err.code === "ENOENT") {
      return null;
    }
    throw err;
  }
}

async function purgeRecordedClaudeProjects(
  rootDir: string,
  isolation: PracticeIsolationEnv,
  driver: PracticeHcDriver,
): Promise<string[]> {
  const existing = await tryReadExistingManifest(rootDir);
  if (existing === null || !existing.launched) {
    return [];
  }
  const hasClaude = existing.terminals.some((t) => t.provider === "claude_code");
  if (!hasClaude) {
    return [];
  }
  const purged: string[] = [];
  for (const dir of [
    existing.workspaces.repoDir,
    existing.workspaces.worktreeDir,
    existing.workspaces.outsideDir,
  ]) {
    if ((await driver.purgeClaudeProject(dir, isolation)).ok) {
      purged.push(dir);
    }
  }
  return purged;
}

async function writePracticeOutputs(
  isolation: PracticeIsolationEnv,
  manifest: PracticeManifest,
): Promise<void> {
  await writeFile(getManifestPath(isolation.rootDir), `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  await writeFile(getEnvScriptPath(isolation.rootDir), buildPracticeEnvScript(isolation), {
    encoding: "utf8",
    mode: 0o600,
  });
}

async function launchSelectedScenarios(
  options: PracticeUpOptions,
  isolation: PracticeIsolationEnv,
  workspaces: PracticeWorkspaces,
  selected: readonly PracticeScenarioSpec[],
): Promise<PracticeTerminalRecord[]> {
  const timeoutMs = options.timeoutMs ?? 45000;
  const pollIntervalMs = options.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
  const concurrency = Math.max(1, options.concurrency ?? DEFAULT_CONCURRENCY);
  await options.driver.serverStart(isolation);
  const originalXdgDataHome = resolveOriginalXdgDataHome(
    options.sourceEnv ?? process.env,
    options.homeDir,
  );
  const needsAuthStub = selected.some((spec) => spec.needsAuthStub);
  let authStub: LoopbackAuthStub | null = null;
  if (needsAuthStub) {
    authStub = await options.driver.startLoopbackAuthStub();
  }
  try {
    return await mapWithConcurrency(selected, concurrency, (spec) =>
      runSingleScenario({
        spec,
        isolation,
        workspaces,
        originalXdgDataHome,
        authStubBaseUrl: authStub?.baseUrl ?? null,
        driver: options.driver,
        timeoutMs,
        pollIntervalMs,
      }),
    );
  } finally {
    if (authStub !== null) {
      await authStub.close();
    }
  }
}

export async function runPracticeDown(
  options: PracticeDownOptions,
): Promise<PracticeDownResult> {
  assertPracticeRootOutsideRepo(options.rootDir, options.pathExists);
  await assertPracticeDirSafeToModify(options.rootDir, options.pathExists);
  const isolation = buildPracticeIsolationEnv(options.rootDir);
  const stopRes = await options.driver.serverStop(isolation);
  const purgedClaudeDirs = await purgeRecordedClaudeProjects(
    isolation.rootDir,
    isolation,
    options.driver,
  );
  await rm(isolation.hcXdgRuntimeDir, { recursive: true, force: true });
  await rm(isolation.rootDir, { recursive: true, force: true });
  return {
    rootDir: isolation.rootDir,
    hcSession: isolation.hcSession,
    serverStopped: stopRes.stopped,
    serverDetail: stopRes.detail,
    purgedClaudeDirs,
    removedDir: true,
  };
}

export async function runPracticeUp(
  options: PracticeUpOptions,
): Promise<PracticeManifest> {
  assertPracticeRootOutsideRepo(options.rootDir, options.pathExists);
  await assertPracticeDirSafeToModify(options.rootDir, options.pathExists);
  const isolation = buildPracticeIsolationEnv(options.rootDir);
  const shouldLaunch = options.launch ?? true;

  await options.driver.serverStop(isolation);
  await purgeRecordedClaudeProjects(isolation.rootDir, isolation, options.driver);
  await rm(isolation.hcXdgRuntimeDir, { recursive: true, force: true });
  await rm(isolation.rootDir, { recursive: true, force: true });
  await prepareIsolationDirs(isolation);

  const fixtureCreator = options.createFixture ?? createPracticeFixture;
  const workspaces = await fixtureCreator({
    rootDir: isolation.rootDir,
    ...(options.runId !== undefined ? { runId: options.runId } : {}),
  });

  const selected = selectPracticeScenarios({
    ...(options.providers !== undefined ? { providers: options.providers } : {}),
    ...(options.scenarioKinds !== undefined
      ? { scenarioKinds: options.scenarioKinds }
      : {}),
  });

  const terminals = shouldLaunch
    ? await launchSelectedScenarios(options, isolation, workspaces, selected)
    : selected.map((spec): PracticeTerminalRecord => ({
        scenarioId: spec.scenarioId,
        scenarioKind: spec.scenarioKind,
        terminalName: spec.terminalName,
        provider: spec.provider,
        workspaceKey: spec.workspaceKey,
        cwd: resolveWorkspaceCwd(workspaces, spec.workspaceKey),
        expectedProjectName: resolveExpectedProjectName(workspaces, spec.workspaceKey),
        expectedStatus: spec.expectedStatus,
        expectedWaitingKind: spec.expectedWaitingKind,
        expectedExitBehavior: spec.expectedExitBehavior,
        notes: spec.notes,
        observed: buildNotLaunchedSummary(),
      }));

  const manifest: PracticeManifest = {
    schemaVersion: 1,
    createdAt: new Date(options.driver.now()).toISOString(),
    launched: shouldLaunch,
    isolation,
    workspaces,
    terminals,
    unreproducibleNotes: [...PRACTICE_UNREPRODUCIBLE_NOTES],
  };

  await writePracticeOutputs(isolation, manifest);
  return manifest;
}

export async function runPracticeStatus(
  options: PracticeStatusOptions,
): Promise<PracticeManifest> {
  const raw = await readFile(getManifestPath(options.rootDir), "utf8");
  const manifest = parseJson(raw, PracticeManifestSchema);
  if (!manifest.launched) {
    return manifest;
  }
  const refreshed = await Promise.all(
    manifest.terminals.map(async (record) => {
      const liveTerm = await options.driver.getTerminal(
        manifest.isolation,
        record.terminalName,
      );
      const specForEval: PracticeScenarioSpec = {
        scenarioId: record.scenarioId,
        scenarioKind: record.scenarioKind,
        terminalName: record.terminalName,
        provider: record.provider === "agy" ? "agy" : "claude_code",
        workspaceKey: record.workspaceKey,
        expectedStatus: record.expectedStatus,
        expectedWaitingKind: record.expectedWaitingKind,
        expectedExitBehavior: record.expectedExitBehavior,
        needsAuthStub: false,
        prompt: null,
        notes: record.notes,
      };
      return {
        ...record,
        observed: buildObservedSummary(specForEval, liveTerm),
      };
    }),
  );
  return { ...manifest, terminals: refreshed };
}
