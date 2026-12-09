import {
  HUB_TRIGGER_EVENTS, SubTaskStateSchema, WorkGroupIdSchema,
  type HubTriggerEvent, type SubTaskState, type WorkGroupId, type WorkGroupState, type WorkGroupTrack,
} from "@orca-board/contract";
import { expect, it } from "vitest";
import type { HubRuleLayer } from "../../../adapters/sqlite-hub-types.ts";
import type { HubSimWorld } from "../hub-sim-driver.ts";
import { SIM_IDS } from "../hub-sim-env.ts";
import { DEFAULT_HUB_RULES, buildRuleScopeKey, buildWakeLockKey } from "../hub-wake-rules.ts";
import {
  COMBINED_RULES, FAST_TRACK_FIXTURE_RULES, FT_FIXTURE_RULE_IDS, FULL_RULE_IDS, createFastTrackWorld, inboxRowsForSubject,
} from "../sim/hub-sim-fast-track-rules.ts";

interface Probe {
  readonly layer: HubRuleLayer;
  readonly workGroupId: WorkGroupId;
  readonly issueNumber: number | null;
  readonly triggerEvent: HubTriggerEvent;
  readonly subjectKey: string;
}

/** 一个事件命中了哪些规则：每条被应用的规则都在同一事务里落一条唤醒锁，按同一把键反查。 */
function hitRuleIds(world: HubSimWorld, probe: Probe): readonly string[] {
  return COMBINED_RULES.filter((r) => r.layer === probe.layer).filter((r) =>
    world.repo.hasWakeLock(
      buildWakeLockKey({
        ruleId: r.ruleId, subjectKey: probe.subjectKey,
        scopeKey: buildRuleScopeKey({
          scope: r.counterScope, projectId: SIM_IDS.projectId, workGroupId: probe.workGroupId,
          issueNumber: probe.issueNumber, targetRole: r.targetRole,
        }),
      }),
    ),
  ).map((r) => r.ruleId);
}

const FLOOD_HEAD_SHA = "ftflood1";

function openFlood(track: WorkGroupTrack, wgState: WorkGroupState, subTaskState: SubTaskState) {
  const env = createFastTrackWorld({ withFastTrackGroup: false });
  env.world.faults.deferDispatchWake = true;
  const workGroupId = WorkGroupIdSchema.parse("m1:wgprobe1");
  env.world.hub.initWorkGroup({ workGroupId, projectId: SIM_IDS.projectId, issueNumber: 1001, track, initialState: wgState });
  env.world.hub.initSubTask({ workGroupId, issueNumber: 1, projectId: SIM_IDS.projectId, initialState: subTaskState, initialHeadSha: FLOOD_HEAD_SHA });
  return { env, workGroupId };
}

async function fireAll(world: HubSimWorld, probes: readonly Probe[]): Promise<readonly string[]> {
  for (const p of probes) {
    await world.hub.handleEvent({
      eventId: `ev:${p.subjectKey}`, triggerEvent: p.triggerEvent, projectId: SIM_IDS.projectId,
      workGroupId: p.workGroupId, issueNumber: p.issueNumber, layer: p.layer, subjectKey: p.subjectKey,
      payload: { headSha: FLOOD_HEAD_SHA },
    });
  }
  return probes.flatMap((p) => hitRuleIds(world, p));
}

const allEventsAt = (layer: HubRuleLayer, workGroupId: WorkGroupId, issueNumber: number | null): readonly Probe[] =>
  HUB_TRIGGER_EVENTS.map((triggerEvent) => ({ layer, workGroupId, issueNumber, triggerEvent, subjectKey: `all-${layer}-${triggerEvent}` }));

function expectOnlyFastTrackHits(hits: readonly string[], businessRows: readonly string[]): void {
  const fullHits = hits.filter((id) => FULL_RULE_IDS.has(id));
  expect(fullHits, "命中 full 规则的次数").toEqual([]);
  const withFastTrack = hits.filter((id) => COMBINED_RULES.find((r) => r.ruleId === id)?.tracks?.includes("fast_track") === true);
  expect(withFastTrack.length, "命中规则里带 fast_track 的条数应等于总命中数（100%）").toBe(hits.length);
  expect(businessRows.every((row) => FT_FIXTURE_RULE_IDS.has(row.split("|")[0] ?? ""))).toBe(true);
}

it("#260 3a② 向 fast_track 工作组（工作组层）投放全部触发事件：命中 full 规则 0 次，没有 fast_track 工作组层规则就不该命中任何规则", async () => {
  const { env, workGroupId } = openFlood("fast_track", "executing", "awaiting_ci");
  try {
    await env.world.hub.start();
    const hits = await fireAll(env.world, allEventsAt("work_group", workGroupId, null));
    expectOnlyFastTrackHits(hits, env.businessRows());
    expect(hits).toEqual([]);
    expect(env.world.hub.getWorkGroup(workGroupId)?.state, "full 的工作组层规则不能把 fast_track 工作组推走").toBe("executing");
    expect(env.world.violations).toEqual([]);
  } finally {
    env.world.close();
  }
});

it("#260 3a② 向 fast_track 工作组的小工单层投放全部触发事件：命中规则 100% 带 fast_track，命中 full 规则 0 次", async () => {
  const { env, workGroupId } = openFlood("fast_track", "executing", "awaiting_ci");
  try {
    await env.world.hub.start();
    const hits = await fireAll(env.world, allEventsAt("sub_task", workGroupId, 1));
    expect(hits.length, "夹具规则应当被命中过").toBeGreaterThan(0);
    expectOnlyFastTrackHits(hits, env.businessRows());
    expect(hits.every((id) => FT_FIXTURE_RULE_IDS.has(id))).toBe(true);
    const allInbox = (["pending", "dispatching", "sent", "delivered", "parked", "dropped"] as const)
      .flatMap((s) => env.world.repo.listInboxByStatus(s))
      .filter((m) => m.workGroupId === workGroupId);
    expect(allInbox.every((m) => FT_FIXTURE_RULE_IDS.has(m.ruleId))).toBe(true);
    expect(env.world.violations).toEqual([]);
  } finally {
    env.world.close();
  }
});

it("#260 3a② 小工单停在 full 规则有、夹具没有的状态时，向 fast_track 小工单投放对应事件：full 规则不能把它推走", async () => {
  const fixtureFromStates = new Set<string>(FAST_TRACK_FIXTURE_RULES.map((r) => r.fromState));
  const leakCandidates = DEFAULT_HUB_RULES.filter(
    (r) => r.layer === "sub_task" && !FAST_TRACK_FIXTURE_RULES.some((f) => f.fromState === r.fromState && f.triggerEvent === r.triggerEvent),
  );
  expect(leakCandidates.length).toBeGreaterThan(0);
  const { env, workGroupId } = openFlood("fast_track", "executing", "queued");
  try {
    await env.world.hub.start();
    const probes: Probe[] = [];
    for (const [i, rule] of leakCandidates.entries()) {
      const issueNumber = 10 + i;
      env.world.hub.initSubTask({ workGroupId, issueNumber, projectId: SIM_IDS.projectId, initialState: SubTaskStateSchema.parse(rule.fromState), initialHeadSha: FLOOD_HEAD_SHA });
      probes.push({ layer: "sub_task", workGroupId, issueNumber, triggerEvent: rule.triggerEvent, subjectKey: `leak-${String(i)}` });
    }
    const hits = await fireAll(env.world, probes);
    expectOnlyFastTrackHits(hits, env.businessRows());
    for (const [i, rule] of leakCandidates.entries()) {
      const st = env.world.hub.getSubTask(workGroupId, 10 + i);
      const mayMove = fixtureFromStates.has(rule.fromState);
      expect(mayMove ? rule.fromState : st?.state, `${rule.ruleId} 的来源状态 ${rule.fromState} 在夹具里没有规则，状态不该变`).toBe(rule.fromState);
      expect(inboxRowsForSubject(env.world, `leak-${String(i)}`).every((m) => FT_FIXTURE_RULE_IDS.has(m.ruleId))).toBe(true);
    }
    expect(env.world.violations).toEqual([]);
  } finally {
    env.world.close();
  }
});

it("#260 3a② 反向：向 full 工作组的两层各投放全部触发事件，命中的全是 full 规则，fast_track 夹具规则 0 次", async () => {
  const { env, workGroupId } = openFlood("full", "executing", "awaiting_ci");
  try {
    await env.world.hub.start();
    const hits = await fireAll(env.world, [
      ...allEventsAt("work_group", workGroupId, null),
      ...allEventsAt("sub_task", workGroupId, 1),
    ]);
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.filter((id) => FT_FIXTURE_RULE_IDS.has(id)), "命中 fast_track 夹具规则的次数").toEqual([]);
    expect(hits.every((id) => FULL_RULE_IDS.has(id))).toBe(true);
    expect(env.businessRows().every((row) => !FT_FIXTURE_RULE_IDS.has(row.split("|")[0] ?? ""))).toBe(true);
    expect(env.world.violations).toEqual([]);
  } finally {
    env.world.close();
  }
});
