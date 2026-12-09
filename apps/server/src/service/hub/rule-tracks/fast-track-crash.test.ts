import type { HubTriggerEvent } from "@orca-board/contract";
import { expect, it } from "vitest";
import { SimulatedProcessKillError } from "../hub-sim-crash-store.ts";
import {
  FT, FT_ST_AFTER_CAP, FT_WG_AFTER_CAP, FT_WG_AFTER_FIRST_HIT, FT_WORKER_SLOT,
  createFastTrackWorld, fireSubTaskEvent, inboxRowsForSubject, type FastTrackWorld,
} from "../sim/hub-sim-fast-track-rules.ts";

interface Scenario {
  readonly name: string;
  readonly setup: readonly (readonly [HubTriggerEvent, string])[];
  readonly target: HubTriggerEvent;
  readonly subject: string;
  readonly expectedInboxForTarget: number;
  readonly expectedSubTaskState: string;
  readonly expectedWorkGroupState: string;
  readonly expectedArmedAlarms: number;
}

const SCENARIOS: readonly Scenario[] = [
  { name: "前 1 次命中（进返工态）", setup: [], target: "ci_failed", subject: "crash-first", expectedInboxForTarget: 1,
    expectedSubTaskState: "rework_required", expectedWorkGroupState: FT_WG_AFTER_FIRST_HIT, expectedArmedAlarms: 1,
  },
  {
    name: "第 2 次命中（转上限目标态）",
    setup: [["ci_failed", "pre1"], ["worker_completed", "pre2"], ["ci_passed", "pre3"]],
    target: "verification_rejected", subject: "crash-cap", expectedInboxForTarget: 0,
    expectedSubTaskState: FT_ST_AFTER_CAP, expectedWorkGroupState: FT_WG_AFTER_CAP, expectedArmedAlarms: 0,
  },
];

interface Snapshot {
  readonly processed: boolean;
  readonly st: { readonly state: string; readonly epoch: number; readonly desiredAction: string | null };
  readonly wg: { readonly state: string; readonly epoch: number };
  readonly armedAlarms: number;
  readonly cancelledAlarms: number;
  readonly inbox: number;
  readonly business: readonly string[];
  readonly haltedEvents: number;
  readonly alerts: number;
}

function snapshot(env: FastTrackWorld, subject: string): Snapshot {
  const st = env.world.hub.getSubTask(FT.wg, FT.issue);
  const wg = env.world.hub.getWorkGroup(FT.wg);
  if (st === null || wg === null) throw new Error("fast_track entities missing");
  const alarms = env.world.repo.listAlarmsForSlot(FT_WORKER_SLOT);
  return {
    processed: env.world.repo.listEventsByStatus("processed").some((e) => e.eventId === `ev:${subject}`),
    st: { state: st.state, epoch: st.stateEpoch, desiredAction: st.desiredAction ?? null },
    wg: { state: wg.state, epoch: wg.stateEpoch },
    armedAlarms: alarms.filter((a) => a.state === "armed").length,
    cancelledAlarms: alarms.filter((a) => a.state === "cancelled").length,
    inbox: inboxRowsForSubject(env.world, subject).length,
    business: env.businessRows().filter((row) => row.split("|")[1] === subject),
    haltedEvents: env.world.repo.listEventsByStatus("halted").length,
    alerts: env.world.repo.listHubAlerts().length,
  };
}

async function prepare(scenario: Scenario): Promise<FastTrackWorld> {
  const env = createFastTrackWorld({ subTaskState: "awaiting_ci" });
  await env.world.hub.start();
  for (const [event, subject] of scenario.setup) await fireSubTaskEvent(env.world, event, subject);
  return env;
}

/** 在第 k 个提交点杀进程；返回这一轮有没有被杀到。 */
async function runKillingAtCommit(env: FastTrackWorld, scenario: Scenario, k: number): Promise<boolean> {
  let killed = false;
  env.world.crashController.armAfterCommits(k);
  try {
    await fireSubTaskEvent(env.world, scenario.target, scenario.subject);
  } catch (err: unknown) {
    if (!(err instanceof SimulatedProcessKillError)) throw err;
    killed = true;
  }
  if (env.world.crashController.consumeKillError() !== null) killed = true;
  env.world.crashController.disarm();
  return killed;
}

const MAX_COMMIT_POINTS = 60;

interface Round {
  readonly k: number;
  readonly mid: Snapshot;
  readonly recovered: Snapshot;
  readonly violations: readonly unknown[];
  readonly invariantError: string | null;
}

interface RoundOutcome {
  readonly round: Round | null;
  readonly uncrashed: Snapshot | null;
}

function invariantErrorOf(env: FastTrackWorld): string | null {
  try {
    env.world.assertAllInvariants();
    return null;
  } catch (err: unknown) {
    return err instanceof Error ? err.message : String(err);
  }
}

async function runRound(scenario: Scenario, k: number): Promise<RoundOutcome> {
  const env = await prepare(scenario);
  try {
    if (!(await runKillingAtCommit(env, scenario, k))) return { round: null, uncrashed: snapshot(env, scenario.subject) };
    env.world.killAndRecreateHub();
    const mid = snapshot(env, scenario.subject);
    await env.world.hub.start();
    const recovered = snapshot(env, scenario.subject);
    return {
      uncrashed: null,
      round: { k, mid, recovered, violations: [...env.world.violations], invariantError: invariantErrorOf(env) },
    };
  } finally {
    env.world.close();
  }
}

async function runBaseline(scenario: Scenario): Promise<{ readonly before: Snapshot; readonly after: Snapshot }> {
  const env = await prepare(scenario);
  try {
    const before = snapshot(env, scenario.subject);
    await fireSubTaskEvent(env.world, scenario.target, scenario.subject);
    return { before, after: snapshot(env, scenario.subject) };
  } finally {
    env.world.close();
  }
}

for (const scenario of SCENARIOS) {
  it(`#260 3a② 任意事务提交点杀进程后恢复（${scenario.name}）：状态、闹钟、业务行零撕裂，同事件收件箱 <= 1，与影子模型一致`, async () => {
    const { before, after } = await runBaseline(scenario);
    expect(before.processed).toBe(false);
    expect(before.business).toEqual([]);
    expect(after.processed).toBe(true);
    expect(after.inbox).toBe(scenario.expectedInboxForTarget);
    expect(after.business).toHaveLength(1);
    expect(after.haltedEvents).toBe(0);
    expect(after.st.state).toBe(scenario.expectedSubTaskState);
    expect(after.wg.state).toBe(scenario.expectedWorkGroupState);
    expect(after.armedAlarms).toBe(scenario.expectedArmedAlarms);

    const rounds: Round[] = [];
    let uncrashedRun: Snapshot | null = null;
    for (let k = 1; k <= MAX_COMMIT_POINTS && uncrashedRun === null; k += 1) {
      const out = await runRound(scenario, k);
      uncrashedRun = out.uncrashed;
      rounds.push(...(out.round === null ? [] : [out.round]));
    }
    expect(uncrashedRun, "提交点数应当有限且被全部走完（最后一轮没再被杀到）").toEqual(after);
    // 提交点：① 外部输入落库 ② 一个同步事务推一步；有收件箱消息时还有 ③ 执行器投递。没有消息的场景只有 ①②。
    const minCommitPoints = scenario.expectedInboxForTarget === 0 ? 2 : 3;
    expect(rounds.length, "至少要在几个不同的提交点真的杀到过").toBeGreaterThanOrEqual(minCommitPoints);
    expect(rounds.every((r, i) => r.k === i + 1), "从第 1 个提交点起连续杀过，不跳点").toBe(true);
    for (const r of rounds) {
      expect(r.mid.inbox, `提交点 ${String(r.k)} 崩溃后同事件收件箱消息数`).toBeLessThanOrEqual(1);
      // 事件已处理就必须整套效果都在；没处理完就必须一点效果都没有。
      expect(r.mid, `提交点 ${String(r.k)}：崩溃瞬间的状态要么全有要么全无`).toEqual(r.mid.processed ? after : before);
      expect(r.recovered.inbox).toBeLessThanOrEqual(1);
      expect(r.recovered, `提交点 ${String(r.k)} 恢复后应与无崩溃一致`).toEqual(after);
      expect(r.violations, `提交点 ${String(r.k)} 恢复后影子模型/不变量违规`).toEqual([]);
      expect(r.invariantError).toBeNull();
    }
  });
}
