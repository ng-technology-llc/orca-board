import { buildObservedSummary, matchesScenarioExpectation } from "./evaluator.ts";
import type { PracticeHcDriver } from "./hc-driver.ts";
import type { OriginalXdgPaths } from "./paths.ts";
import {
  buildScenarioLaunchArgv,
  resolveExpectedProjectName,
  resolveWorkspaceCwd,
} from "./scenarios.ts";
import type {
  HerdrObservedTerminal,
  PracticeIsolationEnv,
  PracticeScenarioSpec,
  PracticeTerminalRecord,
  PracticeWorkspaces,
} from "./types.ts";

const UNREPORTED_SETTLE_MS = 1500;
const SEND_RETRY_MAX_ATTEMPTS = 4;

export interface DriveScenarioParams {
  readonly spec: PracticeScenarioSpec;
  readonly isolation: PracticeIsolationEnv;
  readonly workspaces: PracticeWorkspaces;
  readonly originalXdg: OriginalXdgPaths;
  readonly authStubBaseUrl: string | null;
  readonly driver: PracticeHcDriver;
  readonly timeoutMs: number;
  readonly pollIntervalMs: number;
}

interface DrivenOutcome {
  readonly terminal: HerdrObservedTerminal | null;
  readonly detail: string | null;
}

async function pollUntil(
  driver: PracticeHcDriver,
  timeoutMs: number,
  pollIntervalMs: number,
  check: () => Promise<HerdrObservedTerminal | null>,
  predicate: (term: HerdrObservedTerminal) => boolean,
): Promise<HerdrObservedTerminal | null> {
  const deadline = driver.now() + timeoutMs;
  let last: HerdrObservedTerminal | null = null;
  while (driver.now() <= deadline) {
    last = await check();
    if (last !== null && predicate(last)) {
      return last;
    }
    if (driver.now() >= deadline) {
      break;
    }
    await driver.sleep(pollIntervalMs);
  }
  return last;
}

async function sendTextWithSettleRetry(
  driver: PracticeHcDriver,
  isolation: PracticeIsolationEnv,
  name: string,
  text: string,
  pollIntervalMs: number,
): Promise<string | null> {
  let lastError: string | null = null;
  for (let attempt = 0; attempt < SEND_RETRY_MAX_ATTEMPTS; attempt += 1) {
    const res = await driver.sendText(isolation, name, text);
    if (res.ok) {
      return null;
    }
    lastError = res.stderr.trim();
    if (!/not settled|still starting|unavailable/iu.test(lastError)) {
      return lastError;
    }
    await driver.sleep(Math.max(pollIntervalMs * 2, 100));
  }
  return lastError;
}

async function driveToIdlePastTrust(
  params: DriveScenarioParams,
): Promise<HerdrObservedTerminal | null> {
  const { spec, driver, isolation, timeoutMs, pollIntervalMs } = params;
  const initial = await pollUntil(
    driver,
    timeoutMs,
    pollIntervalMs,
    () => driver.getTerminal(isolation, spec.terminalName),
    (term) =>
      term.reported &&
      (term.status?.state === "idle" ||
        (term.status?.state === "blocked" && term.status.kind === "permission")),
  );
  if (initial === null || initial.status?.state === "idle") {
    return initial;
  }
  const trustKeys =
    spec.provider === "claude_code" ? ["down", "enter"] : ["enter"];
  await driver.sendKeys(isolation, spec.terminalName, trustKeys);
  return pollUntil(
    driver,
    timeoutMs,
    pollIntervalMs,
    () => driver.getTerminal(isolation, spec.terminalName),
    (term) => term.reported && term.status?.state === "idle",
  );
}

async function driveTerminalAfterIdle(
  params: DriveScenarioParams,
  idleState: HerdrObservedTerminal | null,
): Promise<DrivenOutcome> {
  const { spec, driver, isolation, timeoutMs, pollIntervalMs } = params;
  if (spec.scenarioKind === "idle") {
    return { terminal: idleState, detail: null };
  }
  if (spec.scenarioKind === "crash_exit") {
    const pid = idleState?.pid ?? null;
    if (pid === null) {
      return { terminal: idleState, detail: "Missing terminal PID for SIGKILL." };
    }
    driver.killPid(pid, "SIGKILL");
    const crashed = await pollUntil(
      driver,
      timeoutMs,
      pollIntervalMs,
      () => driver.getTerminal(isolation, spec.terminalName),
      (term) => matchesScenarioExpectation(spec, term),
    );
    return { terminal: crashed, detail: null };
  }
  const promptText =
    spec.scenarioKind === "normal_exit" ? "/exit" : spec.prompt;
  if (promptText === null) {
    return { terminal: idleState, detail: "No prompt configured for scenario." };
  }
  const sendErr = await sendTextWithSettleRetry(
    driver,
    isolation,
    spec.terminalName,
    promptText,
    pollIntervalMs,
  );
  if (sendErr !== null) {
    const afterErr = await driver.getTerminal(isolation, spec.terminalName);
    return { terminal: afterErr, detail: `hc send failed: ${sendErr}` };
  }
  const finalTerm = await pollUntil(
    driver,
    timeoutMs,
    pollIntervalMs,
    () => driver.getTerminal(isolation, spec.terminalName),
    (term) => matchesScenarioExpectation(spec, term),
  );
  return { terminal: finalTerm, detail: null };
}

async function driveLaunchedTerminal(
  params: DriveScenarioParams,
): Promise<DrivenOutcome> {
  const { spec, driver, isolation, timeoutMs, pollIntervalMs } = params;
  if (spec.scenarioKind === "unreported") {
    await pollUntil(
      driver,
      timeoutMs,
      pollIntervalMs,
      () => driver.getTerminal(isolation, spec.terminalName),
      (term) => term.state === "live",
    );
    await driver.sleep(Math.min(UNREPORTED_SETTLE_MS, pollIntervalMs * 4));
    return {
      terminal: await driver.getTerminal(isolation, spec.terminalName),
      detail: null,
    };
  }
  if (spec.provider === "agy" && spec.scenarioKind === "waiting_approval") {
    const blocked = await pollUntil(
      driver,
      timeoutMs,
      pollIntervalMs,
      () => driver.getTerminal(isolation, spec.terminalName),
      (term) => matchesScenarioExpectation(spec, term),
    );
    return { terminal: blocked, detail: null };
  }
  const idleState = await driveToIdlePastTrust(params);
  return driveTerminalAfterIdle(params, idleState);
}

export async function runSingleScenario(
  params: DriveScenarioParams,
): Promise<PracticeTerminalRecord> {
  const { spec, isolation, workspaces, driver } = params;
  const cwd = resolveWorkspaceCwd(workspaces, spec.workspaceKey);
  const expectedProjectName = resolveExpectedProjectName(
    workspaces,
    spec.workspaceKey,
  );
  const commandArgv = buildScenarioLaunchArgv({
    spec,
    originalXdg: params.originalXdg,
    orcaHome: isolation.orcaHome,
    authStubBaseUrl: params.authStubBaseUrl,
  });

  await driver.runTerminal({
    isolation,
    name: spec.terminalName,
    cwd,
    commandArgv,
  });

  const outcome = await driveLaunchedTerminal(params);
  return {
    scenarioId: spec.scenarioId,
    scenarioKind: spec.scenarioKind,
    terminalName: spec.terminalName,
    provider: spec.provider,
    workspaceKey: spec.workspaceKey,
    cwd,
    expectedProjectName,
    expectedStatus: spec.expectedStatus,
    expectedWaitingKind: spec.expectedWaitingKind,
    expectedExitBehavior: spec.expectedExitBehavior,
    notes: spec.notes,
    observed: buildObservedSummary(spec, outcome.terminal, outcome.detail),
  };
}
