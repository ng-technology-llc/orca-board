import fc from "fast-check";
import type { HubTestSabotage } from "./hub-service-types.ts";
import {
  SimAlarmTickCmd,
  SimBypassTurnCmd,
  SimEventCmd,
  SimFaultToggleCmd,
  SimReconnectCmd,
  SimResetBreakerCmd,
  SimTerminalStatusCmd,
  verifyFinalLiveness,
  type HubSimModel,
} from "./hub-sim-commands.ts";
import { HubSimWorld } from "./hub-sim-driver.ts";
import { extractCommandsReplayPath } from "./hub-sim-config.ts";
import { SIM_IDS } from "./hub-sim-env.ts";

function buildHubCommandArbs() {
  const crashAtArb = fc.constantFrom<number | null>(null, null, 1, 2, 3, 4, 5, 6);
  const eventArb = fc.tuple(
    fc.constantFrom<"ci_failed" | "ci_passed" | "verification_rejected" | "pr_merged" | "owner_question_answered" | "quota_exhausted_failover">(
      "ci_failed", "ci_failed", "ci_failed", "verification_rejected", "verification_rejected", "ci_passed", "pr_merged", "owner_question_answered",
    ),
    fc.constantFrom<1 | 2>(1, 1, 1, 2),
    fc.integer({ min: 1, max: 5 }),
    crashAtArb,
    fc.constantFrom(false, false, false, false, true),
  ).map(([t, wg, s, killAt, wireKill]) => new SimEventCmd(t, wg, s, killAt, wireKill));
  const statusArb = fc.tuple(
    fc.constantFrom(SIM_IDS.worker1, SIM_IDS.worker1, SIM_IDS.verifier1, SIM_IDS.auditor1),
    fc.constantFrom<"idle" | "working" | "waiting">("idle", "idle", "working", "waiting"),
    crashAtArb,
  ).map(([a, st, killAt]) => new SimTerminalStatusCmd(a, st, killAt));
  const bypassArb = crashAtArb.map((killAt) => new SimBypassTurnCmd(SIM_IDS.worker1, killAt));
  const alarmArb = fc.tuple(
    fc.constantFrom(15_000, 31_000, 31_000),
    fc.constantFrom(false, false, true),
    crashAtArb,
  ).map(([ms, p, killAt]) => new SimAlarmTickCmd(ms, p, killAt));
  const resetArb = crashAtArb.map((killAt) => new SimResetBreakerCmd(killAt));

  return [
    eventArb,
    eventArb,
    eventArb,
    eventArb,
    eventArb,
    statusArb,
    bypassArb,
    fc.constantFrom("wake", "defer", "stop", "probe", "github", "clear").map((k) => new SimFaultToggleCmd(k)),
    alarmArb,
    alarmArb,
    fc.tuple(fc.boolean(), crashAtArb).map(([fail, killAt]) => new SimReconnectCmd(fail, killAt)),
    resetArb,
  ];
}

export interface HubSimRunOptions {
  readonly numRuns: number;
  readonly seed: number;
  readonly path?: string;
  readonly commandsReplayPath?: string;
  readonly testSabotage?: HubTestSabotage;
  readonly omitStateWriterWrap?: boolean;
  readonly endOnFailure?: boolean;
}

export type HubSimCheckResult =
  | {
      readonly ok: true;
      readonly seed: number;
      readonly requestedRuns: number;
      readonly executedRuns: number;
      readonly totalMidTxKills: number;
      readonly durationMs: number;
    }
  | {
      readonly ok: false;
      readonly seed: number;
      readonly requestedRuns: number;
      readonly executedRuns: number;
      readonly numShrinks: number;
      readonly totalMidTxKills: number;
      readonly durationMs: number;
      readonly counterexamplePath: string | null;
      readonly commandsReplayPath: string | null;
      readonly counterexample: string;
      readonly errorMessage: string;
      readonly reportMessage: string;
      readonly errorInstance: unknown;
    };

function extractErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  return String(err);
}

function formatCounterexample(counterexample: unknown): string {
  if (counterexample === null || counterexample === undefined) return "";
  return fc.stringify(counterexample);
}

function buildFailedCheckResult<T>(params: {
  readonly details: fc.RunDetails<T>;
  readonly requestedRuns: number;
  readonly totalMidTxKills: number;
  readonly durationMs: number;
}): Extract<HubSimCheckResult, { readonly ok: false }> {
  const counterexample = formatCounterexample(params.details.counterexample);
  const errorMessage = extractErrorMessage(params.details.errorInstance);
  const reportMessage = fc.defaultReportMessage(params.details) ?? errorMessage;
  return {
    ok: false,
    seed: params.details.seed,
    requestedRuns: params.requestedRuns,
    executedRuns: params.details.numRuns,
    numShrinks: params.details.numShrinks,
    totalMidTxKills: params.totalMidTxKills,
    durationMs: params.durationMs,
    counterexamplePath: params.details.counterexamplePath,
    commandsReplayPath: extractCommandsReplayPath(counterexample),
    counterexample,
    errorMessage,
    reportMessage,
    errorInstance: params.details.errorInstance,
  };
}

export async function checkPropertySimulation(
  options: HubSimRunOptions,
): Promise<HubSimCheckResult> {
  let totalMidTxKills = 0;
  const startedAtMs = performance.now();
  const cmdOptions = {
    maxCommands: 20,
    ...(options.commandsReplayPath !== undefined
      ? { replayPath: options.commandsReplayPath }
      : {}),
  };
  const details = await fc.check(
    fc.asyncProperty(fc.commands(buildHubCommandArbs(), cmdOptions), async (cmds) => {
      const world = new HubSimWorld({
        ...(options.testSabotage !== undefined ? { testSabotage: options.testSabotage } : {}),
        ...(options.omitStateWriterWrap === true ? { omitStateWriterWrap: true } : {}),
      });
      try {
        await world.hub.start();
        const model: HubSimModel = { step: 0, eventCounter: 0, alarmArmed: false };
        await fc.asyncModelRun(() => ({ model, real: world }), cmds);
        await verifyFinalLiveness(world);
        totalMidTxKills += world.crashController.totalKillsTriggered;
      } finally {
        world.close();
      }
    }),
    {
      numRuns: options.numRuns,
      seed: options.seed,
      ...(options.path !== undefined ? { path: options.path } : {}),
      ...(options.endOnFailure === true ? { endOnFailure: true } : {}),
    },
  );
  const durationMs = Math.max(0, Math.round(performance.now() - startedAtMs));

  if (!details.failed) {
    return {
      ok: true,
      seed: details.seed,
      requestedRuns: options.numRuns,
      executedRuns: details.numRuns,
      totalMidTxKills,
      durationMs,
    };
  }
  return buildFailedCheckResult({
    details,
    requestedRuns: options.numRuns,
    totalMidTxKills,
    durationMs,
  });
}

export async function runPropertySimulation(
  options: HubSimRunOptions,
): Promise<number> {
  const result = await checkPropertySimulation(options);
  if (!result.ok) {
    throw new Error(result.reportMessage, { cause: result.errorInstance });
  }
  return result.totalMidTxKills;
}

export async function runSabotageExpectingFailure(options: {
  readonly numRuns: number;
  readonly seed: number;
  readonly testSabotage: HubTestSabotage;
  readonly omitStateWriterWrap?: boolean;
}): Promise<string> {
  try {
    await runPropertySimulation({ ...options, endOnFailure: true });
    return "";
  } catch (err: unknown) {
    const causeText = err instanceof Error && "cause" in err ? String(err.cause) : "";
    return `${err instanceof Error ? err.message : String(err)}\n${causeText}`;
  }
}
