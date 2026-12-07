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

export async function runPropertySimulation(options: {
  readonly numRuns: number;
  readonly seed: number;
  readonly testSabotage?: HubTestSabotage;
  readonly endOnFailure?: boolean;
}): Promise<number> {
  let totalMidTxKills = 0;
  await fc.assert(
    fc.asyncProperty(fc.commands(buildHubCommandArbs(), { maxCommands: 20 }), async (cmds) => {
      const world = new HubSimWorld(
        options.testSabotage !== undefined ? { testSabotage: options.testSabotage } : {},
      );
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
      ...(options.endOnFailure === true ? { endOnFailure: true } : {}),
    },
  );
  return totalMidTxKills;
}

export async function runSabotageExpectingFailure(options: {
  readonly numRuns: number;
  readonly seed: number;
  readonly testSabotage: HubTestSabotage;
}): Promise<string> {
  try {
    await runPropertySimulation({ ...options, endOnFailure: true });
    return "";
  } catch (err: unknown) {
    const causeText = err instanceof Error && "cause" in err ? String(err.cause) : "";
    return `${err instanceof Error ? err.message : String(err)}\n${causeText}`;
  }
}
