import {
  AgentIdSchema,
  WorkGroupIdSchema,
  type HubTriggerEvent,
  type WorkGroupId,
} from "@orca-board/contract";
import { expect, it } from "vitest";
import { HubSimWorld } from "../hub-sim-driver.ts";
import { SIM_IDS, makeTerminalState } from "../hub-sim-env.ts";
import type {
  HubReleaseScopeLockEffectInput,
  HubRotateRoleSlotEffectInput,
  HubTransitionRule,
} from "../hub-types.ts";
import { DEFAULT_HUB_RULES, buildRoleSlotKey, buildRuleScopeKey } from "../hub-wake-rules.ts";

const FT_WG = WorkGroupIdSchema.parse("m1:wgextra1");
const FT_WORKER_1 = AgentIdSchema.parse("m1:simexw1");
const FT_WORKER_2 = AgentIdSchema.parse("m1:simexw2");
const TEST_SHA = "aaaa1111aaaa1111aaaa1111aaaa1111aaaa1111";

function makeSubTaskRule(overrides: Partial<HubTransitionRule> & Pick<HubTransitionRule, "ruleId">): HubTransitionRule {
  return {
    layer: "sub_task",
    tracks: ["fast_track"],
    fromState: "awaiting_ci",
    triggerEvent: "ci_failed",
    toState: "rework_required",
    targetRole: "worker",
    promptTemplateKey: "wake_worker_fix_ci",
    counterScope: "sub_task",
    maxTriggerCount: null,
    ...overrides,
  };
}

const EFFECT_HANDLER_TEST_RULES: readonly HubTransitionRule[] = [
  makeSubTaskRule({
    ruleId: "wr:ft-eff-arm",
    fromState: "awaiting_ci", triggerEvent: "ci_failed", toState: "rework_required", maxTriggerCount: 2,
    effects: [
      { kind: "arm_alarm", target: "slot", role: "worker" },
      { kind: "rotate_role_slot", role: "worker", desiredState: "running", spawnReason: "stuck_restart" },
    ],
  }),
  makeSubTaskRule({
    ruleId: "wr:ft-eff-finish",
    fromState: "rework_required", triggerEvent: "pr_merged", toState: "merged",
    targetRole: null, promptTemplateKey: null, alsoTransitionWorkGroupTo: "disbanded",
    effects: [
      { kind: "cancel_alarms", target: "work_group" },
      { kind: "release_scope_lock_and_promote" },
    ],
  }),
];

const SEED_WORKING_RULE: HubTransitionRule = makeSubTaskRule({
  ruleId: "wr:ft-seed-done",
  fromState: "working",
  triggerEvent: "worker_completed",
  toState: "awaiting_ci",
  targetRole: null,
  promptTemplateKey: null,
});

function setupFastTrackTwoTasks(rules: readonly HubTransitionRule[], effectHandlers?: {
  readonly rotateRoleSlotInTx?: (input: HubRotateRoleSlotEffectInput) => void;
  readonly releaseScopeLockAndPromoteInTx?: (input: HubReleaseScopeLockEffectInput) => void;
}): HubSimWorld {
  const world = new HubSimWorld({
    rules: [...DEFAULT_HUB_RULES, SEED_WORKING_RULE, ...rules],
    ...(effectHandlers !== undefined ? { effectHandlers } : {}),
  });
  world.terminals.set(FT_WORKER_1, makeTerminalState(FT_WORKER_1, world.clock.nowMsValue(), "idle"));
  world.terminals.set(FT_WORKER_2, makeTerminalState(FT_WORKER_2, world.clock.nowMsValue(), "idle"));
  world.hub.initWorkGroup({ workGroupId: FT_WG, projectId: SIM_IDS.projectId, issueNumber: 950, track: "fast_track", initialState: "executing" });
  world.hub.initSubTask({ workGroupId: FT_WG, issueNumber: 301, projectId: SIM_IDS.projectId, initialState: "working" });
  world.hub.initSubTask({ workGroupId: FT_WG, issueNumber: 302, projectId: SIM_IDS.projectId, initialState: "working" });
  world.hub.registerRole({ agentId: FT_WORKER_1, terminalId: world.terminals.get(FT_WORKER_1)?.terminalId ?? null, projectId: SIM_IDS.projectId, workGroupId: FT_WG, issueNumber: 301, role: "worker" });
  world.hub.registerRole({ agentId: FT_WORKER_2, terminalId: world.terminals.get(FT_WORKER_2)?.terminalId ?? null, projectId: SIM_IDS.projectId, workGroupId: FT_WG, issueNumber: 302, role: "worker" });
  return world;
}

async function startAndSeedSha(world: HubSimWorld): Promise<void> {
  await world.hub.start();
  await sendStEvent(world, FT_WG, 301, "worker_completed", "seed-301");
  await sendStEvent(world, FT_WG, 302, "worker_completed", "seed-302");
}

function sendStEvent(world: HubSimWorld, wgId: WorkGroupId, issue: number, triggerEvent: HubTriggerEvent, subjectKey: string): Promise<unknown> {
  return world.hub.handleEvent({
    eventId: `ev:${subjectKey}`, triggerEvent, projectId: SIM_IDS.projectId,
    workGroupId: wgId, issueNumber: issue, layer: "sub_task", subjectKey,
    payload: { headSha: TEST_SHA },
  });
}

it("isolates sub_task counterGroup counts across sub-tasks, shares work_group scope, and resets via resetRuleCounters", async () => {
  const subScopeRules: readonly HubTransitionRule[] = [
    makeSubTaskRule({
      ruleId: "wr:ft-sub-cg",
      counterGroup: { groupKey: "st_rework", scope: "sub_task", maxTriggers: 1, onCapReached: { toState: "cancelled" } },
    }),
    makeSubTaskRule({
      ruleId: "wr:ft-sub-back", fromState: "rework_required", triggerEvent: "worker_completed",
      toState: "awaiting_ci", targetRole: null, promptTemplateKey: null,
    }),
  ];
  const world = setupFastTrackTwoTasks(subScopeRules);
  try {
    await startAndSeedSha(world);
    await sendStEvent(world, FT_WG, 301, "ci_failed", "s301-1");
    await sendStEvent(world, FT_WG, 302, "ci_failed", "s302-1");
    expect(world.hub.getSubTask(FT_WG, 301)?.state).toBe("rework_required");
    expect(world.hub.getSubTask(FT_WG, 302)?.state).toBe("rework_required");

    const scope301 = buildRuleScopeKey({ scope: "sub_task", projectId: SIM_IDS.projectId, workGroupId: FT_WG, issueNumber: 301, targetRole: "worker" });
    world.hub.resetRuleCounters(scope301);
    await sendStEvent(world, FT_WG, 301, "worker_completed", "s301-back");
    await sendStEvent(world, FT_WG, 301, "ci_failed", "s301-2");
    expect(world.hub.getSubTask(FT_WG, 301)?.state).toBe("rework_required");
    world.assertAllInvariants();
  } finally {
    world.close();
  }

  const wgScopeRules: readonly HubTransitionRule[] = [
    makeSubTaskRule({
      ruleId: "wr:ft-wg-cg",
      counterGroup: { groupKey: "wg_rework", scope: "work_group", maxTriggers: 1, onCapReached: { toState: "cancelled" } },
    }),
  ];
  const world2 = setupFastTrackTwoTasks(wgScopeRules);
  try {
    await startAndSeedSha(world2);
    await sendStEvent(world2, FT_WG, 301, "ci_failed", "wg-1");
    await sendStEvent(world2, FT_WG, 302, "ci_failed", "wg-2");
    expect(world2.hub.getSubTask(FT_WG, 301)?.state).toBe("rework_required");
    expect(world2.hub.getSubTask(FT_WG, 302)?.state).toBe("cancelled");
    world2.assertAllInvariants();
  } finally {
    world2.close();
  }
});

it("supports counterGroup onCapReached: trip_breaker", async () => {
  const tripRules: readonly HubTransitionRule[] = [
    makeSubTaskRule({
      ruleId: "wr:ft-trip-cg",
      counterGroup: { groupKey: "trip_rework", scope: "sub_task", maxTriggers: 1, onCapReached: "trip_breaker" },
    }),
    makeSubTaskRule({
      ruleId: "wr:ft-trip-back", fromState: "rework_required", triggerEvent: "worker_completed",
      toState: "awaiting_ci", targetRole: null, promptTemplateKey: null,
    }),
  ];
  const world = setupFastTrackTwoTasks(tripRules);
  try {
    await startAndSeedSha(world);
    await sendStEvent(world, FT_WG, 301, "ci_failed", "t1");
    await sendStEvent(world, FT_WG, 301, "worker_completed", "t2");
    await sendStEvent(world, FT_WG, 301, "ci_failed", "t3");
    const slot = buildRoleSlotKey({ projectId: SIM_IDS.projectId, workGroupId: FT_WG, issueNumber: 301, role: "worker" });
    expect(world.hub.getRole(slot)?.trippedReason).toBe("rework_limit");
    expect(world.hub.getSubTask(FT_WG, 301)?.state).toBe("halted");
    expect(world.hub.getWorkGroup(FT_WG)?.state).toBe("halted");
    world.assertAllInvariants();
  } finally {
    world.close();
  }
});

it("rolls back state, alarms, and external handler writes atomically if an effect handler throws", async () => {
  const world = setupFastTrackTwoTasks(EFFECT_HANDLER_TEST_RULES, {
    rotateRoleSlotInTx: (input) => {
      world.db.prepare("INSERT INTO ext_effect_log (kind, target) VALUES (?, ?)").run("rotate", input.roleSlotKey);
    },
    releaseScopeLockAndPromoteInTx: (input) => {
      world.db.prepare("INSERT INTO ext_effect_log (kind, target) VALUES (?, ?)").run("unlock", input.workGroupId);
      throw new Error("INJECTED_LOCK_RELEASE_FAIL");
    },
  });
  world.db.exec("CREATE TABLE ext_effect_log (kind TEXT NOT NULL, target TEXT NOT NULL)");
  try {
    await startAndSeedSha(world);
    await sendStEvent(world, FT_WG, 301, "ci_failed", "eff-1");
    await sendStEvent(world, FT_WG, 302, "ci_failed", "eff-2");
    expect(world.hub.listArmedAlarms().filter((a) => a.workGroupId === FT_WG)).toHaveLength(2);

    await sendStEvent(world, FT_WG, 301, "pr_merged", "eff-fail");
    expect(world.hub.getSubTask(FT_WG, 301)?.state).toBe("rework_required");
    expect(world.hub.getWorkGroup(FT_WG)?.state).toBe("executing");
    expect(world.hub.listArmedAlarms().filter((a) => a.workGroupId === FT_WG)).toHaveLength(2);
    expect(world.db.prepare("SELECT kind FROM ext_effect_log WHERE kind = 'unlock'").all()).toHaveLength(0);
  } finally {
    world.close();
  }
});

it("invokes rotate_role_slot, release_scope_lock_and_promote, and work_group cancel_alarms in runSyncTx", async () => {
  const rotations: HubRotateRoleSlotEffectInput[] = [];
  const lockReleases: HubReleaseScopeLockEffectInput[] = [];
  const worldOk = setupFastTrackTwoTasks(EFFECT_HANDLER_TEST_RULES, {
    rotateRoleSlotInTx: (input) => {
      rotations.push(input);
      worldOk.db.prepare("INSERT INTO ext_effect_log (kind, target) VALUES (?, ?)").run("rotate", input.roleSlotKey);
    },
    releaseScopeLockAndPromoteInTx: (input) => {
      lockReleases.push(input);
      worldOk.db.prepare("INSERT INTO ext_effect_log (kind, target) VALUES (?, ?)").run("unlock", input.workGroupId);
    },
  });
  worldOk.db.exec("CREATE TABLE ext_effect_log (kind TEXT NOT NULL, target TEXT NOT NULL)");
  try {
    await startAndSeedSha(worldOk);
    await sendStEvent(worldOk, FT_WG, 301, "ci_failed", "ok-1");
    await sendStEvent(worldOk, FT_WG, 302, "ci_failed", "ok-2");
    expect(rotations).toHaveLength(2);
    expect(rotations[0]?.spawnReason).toBe("stuck_restart");
    expect(worldOk.hub.listArmedAlarms().filter((a) => a.workGroupId === FT_WG)).toHaveLength(2);

    await sendStEvent(worldOk, FT_WG, 301, "pr_merged", "ok-merge");
    expect(worldOk.hub.getSubTask(FT_WG, 301)?.state).toBe("merged");
    expect(worldOk.hub.getWorkGroup(FT_WG)?.state).toBe("disbanded");
    expect(worldOk.hub.listArmedAlarms().filter((a) => a.workGroupId === FT_WG)).toHaveLength(0);
    expect(lockReleases).toHaveLength(1);
    expect(worldOk.db.prepare("SELECT kind FROM ext_effect_log WHERE kind = 'unlock'").all()).toHaveLength(1);
    worldOk.assertAllInvariants();
  } finally {
    worldOk.close();
  }
});
