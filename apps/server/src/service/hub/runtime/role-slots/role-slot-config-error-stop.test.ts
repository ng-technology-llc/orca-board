// #266 3c⑤（#259 2⑤ 后半）：起角色撞上配置硬错（装了两家可用 AI 却配成同家，或只装一家却配成同一模型），
// 判 permanent_failure 后迁入 stopped_for_owner、写告警、放锁（同 3c③ 的收口：该组锁行 0、收件箱 pending/parked 0、
// 排队的重叠范围工作组获锁并收到 1 条 scope_lock_acquired）。
// 测试假定：HubService.requestScopeLock({ projectId, workGroupId, allowedPaths }) 申请范围锁，重叠就排队。
import { WorkGroupIdSchema, type WorkGroupId } from "@orca-board/contract";
import { afterEach, describe, expect, it } from "vitest";
import { countScopeLockRows } from "../../../../adapters/sqlite/sqlite-scope-lock-test-fixture.ts";
import { eventsOf } from "./slot-world-queries-test-fixture.ts";
import { PROJECT_ID, SlotWorld, WORK_GROUP_ID } from "./slot-world.test.ts";

const AGY_NEON = '[[models]]\nrole = "worker"\nprovider = "agy"\nmodel = "Gemini 4 Neon (High)"\n';
const AGY_CARBON_VERIFIER = '[[models]]\nrole = "verifier"\nprovider = "agy"\nmodel = "Gemini 4 Carbon (High)"\n';
const AGY_NEON_VERIFIER = '[[models]]\nrole = "verifier"\nprovider = "agy"\nmodel = "Gemini 4 Neon (High)"\n';
const ONLY_AGY_INSTALLED = '[providers.claude_code]\nenabled = false\n';

const QUEUED_WG: WorkGroupId = WorkGroupIdSchema.parse("m1:wg-266-queued");
const SHARED_PATH = "apps/server/src/fast-lane-fixture/shared.ts";

const worlds: SlotWorld[] = [];

afterEach(() => {
  while (worlds.length > 0) worlds.pop()?.close();
});

function acquiredEventsFor(world: SlotWorld, workGroupId: WorkGroupId): number {
  return eventsOf(world, "scope_lock_acquired").filter((e) => e.workGroupId === workGroupId).length;
}

function pendingOrParkedInbox(world: SlotWorld, workGroupId: WorkGroupId): number {
  return (["pending", "parked"] as const)
    .flatMap((status) => world.rawHubStore.listInboxByStatus(status))
    .filter((m) => m.workGroupId === workGroupId).length;
}

function unresolvedAlertKinds(world: SlotWorld, workGroupId: WorkGroupId): readonly string[] {
  return world.hub.listAlerts().filter((a) => a.workGroupId === workGroupId && a.resolvedAt === null).map((a) => a.kind);
}

/**
 * 本组先持锁、另一个完整工作组申请重叠路径排队，然后登记一个配置有硬错的验收槽位并起中枢。
 * 排队组停在「等交办人批计划」（`awaiting_owner_approval`）：完整工作组规则表里只有 `awaiting_scope_lock`
 * 收到 `scope_lock_acquired` 会起角色（`wr:scope-acquired-tests` 起 verifier），而整台模拟共用同一份配错的配置，
 * 排队组若起角色也会判 `permanent_failure` 并停下放锁；停在这个状态，晋升持锁后不起任何角色，收口结果只反映本组。
 */
async function runMisconfiguredVerifierSlot(toml: string): Promise<SlotWorld> {
  const world = new SlotWorld({ toml });
  worlds.push(world);
  world.seedWorkGroup();
  world.hub.initWorkGroup({
    workGroupId: QUEUED_WG, projectId: PROJECT_ID, issueNumber: 9267, track: "full", initialState: "awaiting_owner_approval",
  });
  await Promise.resolve(world.hub.requestScopeLock({
    projectId: PROJECT_ID, workGroupId: WORK_GROUP_ID, allowedPaths: [SHARED_PATH, "apps/server/src/fast-lane-fixture/holder.ts"],
  }));
  await Promise.resolve(world.hub.requestScopeLock({
    projectId: PROJECT_ID, workGroupId: QUEUED_WG, allowedPaths: [SHARED_PATH, "docs/fast-lane-fixture/queued.md"],
  }));
  expect(countScopeLockRows(world.dbFile, WORK_GROUP_ID), "前提：本组持有范围锁").toBeGreaterThan(0);
  expect(acquiredEventsFor(world, QUEUED_WG), "前提：重叠范围的组在排队").toBe(0);
  expect(unresolvedAlertKinds(world, WORK_GROUP_ID), "前提：本组还没有告警").toEqual([]);
  world.addSlot("verifier");
  await world.hub.start();
  for (let i = 0; i < 6; i += 1) await world.advance(60_000);
  return world;
}

interface ClosureSummary {
  readonly permanentFailures: number;
  readonly workGroupState: string;
  readonly hasUnresolvedAlert: boolean;
  readonly holderLockRows: number;
  readonly holderPendingOrParked: number;
  readonly queuedAcquiredEvents: number;
  readonly queuedHoldsLock: boolean;
}

function closureSummary(world: SlotWorld): ClosureSummary {
  return {
    permanentFailures: world.outcomes.filter((o) => o === "permanent_failure").length,
    workGroupState: world.hub.getWorkGroup(WORK_GROUP_ID)?.state ?? "missing",
    hasUnresolvedAlert: unresolvedAlertKinds(world, WORK_GROUP_ID).length > 0,
    holderLockRows: countScopeLockRows(world.dbFile, WORK_GROUP_ID),
    holderPendingOrParked: pendingOrParkedInbox(world, WORK_GROUP_ID),
    queuedAcquiredEvents: acquiredEventsFor(world, QUEUED_WG),
    queuedHoldsLock: countScopeLockRows(world.dbFile, QUEUED_WG) > 0,
  };
}

/** 判 permanent_failure 恰好 1 次、迁入 stopped_for_owner、写告警、该组锁行 0、收件箱 pending/parked 0、排队组获锁并收到 1 条 scope_lock_acquired。 */
const STOPPED_FOR_OWNER_WITH_CLOSURE: ClosureSummary = {
  permanentFailures: 1,
  workGroupState: "stopped_for_owner",
  hasUnresolvedAlert: true,
  holderLockRows: 0,
  holderPendingOrParked: 0,
  queuedAcquiredEvents: 1,
  queuedHoldsLock: true,
};

describe("#266 3c⑤ 起角色配置硬错：permanent_failure 后迁入 stopped_for_owner 并收口", () => {
  it("#266 3c⑤ 装了两家可用 AI 却配成同家：判 permanent_failure、迁入 stopped_for_owner、写告警、放锁并晋升排队组", async () => {
    const world = await runMisconfiguredVerifierSlot(`${AGY_NEON}${AGY_CARBON_VERIFIER}`);
    expect(closureSummary(world)).toEqual(STOPPED_FOR_OWNER_WITH_CLOSURE);
  });

  it("#266 3c⑤ 只装一家却配成同一模型：判 permanent_failure、迁入 stopped_for_owner、写告警、放锁并晋升排队组", async () => {
    const world = await runMisconfiguredVerifierSlot(`${ONLY_AGY_INSTALLED}${AGY_NEON}${AGY_NEON_VERIFIER}`);
    expect(closureSummary(world)).toEqual(STOPPED_FOR_OWNER_WITH_CLOSURE);
  });
});
