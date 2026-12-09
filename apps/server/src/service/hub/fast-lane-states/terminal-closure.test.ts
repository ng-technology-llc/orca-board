// #266 3c③：进入 escalated 或 stopped_for_owner 的同一事务后，该组 scope_locks 残留行数为 0、
// 组内 pending/parked 收件箱行数为 0、排队中的重叠范围工作组同事务获锁并收到 1 条 scope_lock_acquired。
// 「同一事务」用逐个提交点杀进程来验：被杀那一刻的库要么一点没变、要么上面几样全都到位。
// 测试假定：HubService.requestScopeLock({ projectId, workGroupId, allowedPaths }) 申请范围锁，
// 与已持锁组的路径重叠就排队；锁存在 scope_locks 或 hub_scope_locks 表里（带 work_group_id 列，持锁和排队的组都有行）。
import type { WorkGroupId } from "@orca-board/contract";
import { describe, expect, it } from "vitest";
import { countScopeLockRowsInDb } from "../../../adapters/sqlite/sqlite-scope-lock-test-fixture.ts";
import type { HubSimWorld } from "../hub-sim-driver.ts";
import { SimulatedProcessKillError } from "../hub-sim-crash-store.ts";
import {
  FL, FL_TERMINAL_TRIGGERS, createFastLaneStatesWorld, driveToReworkWithPendingWake, eventCountFor,
  fireFastLaneSubTaskEvent, pendingOrParkedInboxCount, requestScopeLock,
} from "../sim/hub-sim-fast-lane-states.ts";

type TerminalKind = keyof typeof FL_TERMINAL_TRIGGERS;

const SUB_TASK_TERMINAL: Readonly<Record<TerminalKind, string>> = {
  escalated: "escalated_to_full_track",
  stopped_for_owner: "stopped_for_owner",
};

const MAX_COMMIT_POINTS = 30;

interface ClosureSnapshot {
  readonly wgState: string;
  readonly subTaskState: string;
  readonly holderLockRows: number;
  readonly holderPendingOrParked: number;
  readonly queuedAcquiredEvents: number;
}

function scopeLockRowCount(world: HubSimWorld, workGroupId: WorkGroupId): number {
  return countScopeLockRowsInDb(world.db, workGroupId);
}

function snapshot(world: HubSimWorld): ClosureSnapshot {
  return {
    wgState: world.hub.getWorkGroup(FL.wg)?.state ?? "missing",
    subTaskState: world.hub.getSubTask(FL.wg, FL.issue)?.state ?? "missing",
    holderLockRows: scopeLockRowCount(world, FL.wg),
    holderPendingOrParked: pendingOrParkedInboxCount(world, FL.wg),
    queuedAcquiredEvents: eventCountFor(world, FL.queuedWg, "scope_lock_acquired"),
  };
}

/** 快车道组先持锁，完整工作组随后申请重叠路径排队；快车道小工单走到 rework_required，工人收件箱留 1 条待送消息。 */
async function prepare(): Promise<HubSimWorld> {
  const world = createFastLaneStatesWorld({ withQueuedWorkGroup: true });
  await world.hub.start();
  await requestScopeLock(world, FL.wg, [FL.sharedPath, FL.holderOnlyPath]);
  await requestScopeLock(world, FL.queuedWg, [FL.sharedPath, FL.queuedOnlyPath]);
  await driveToReworkWithPendingWake(world);
  return world;
}

function fireTerminal(world: HubSimWorld, kind: TerminalKind): Promise<unknown> {
  return fireFastLaneSubTaskEvent(world, FL_TERMINAL_TRIGGERS[kind], `fl266-${kind}`);
}

function expectPrepared(before: ClosureSnapshot): void {
  expect(before.subTaskState).toBe("rework_required");
  expect(before.holderLockRows, "前提：快车道组持有范围锁（库里有该组的锁行）").toBeGreaterThan(0);
  expect(before.holderPendingOrParked, "前提：快车道组收件箱里有待送消息").toBeGreaterThan(0);
  expect(before.queuedAcquiredEvents, "前提：重叠范围的组在排队，还没收到 scope_lock_acquired").toBe(0);
}

/** 不杀进程跑一遍，拿到进终态前后两份快照。 */
async function runBaseline(kind: TerminalKind): Promise<{ readonly before: ClosureSnapshot; readonly after: ClosureSnapshot }> {
  const world = await prepare();
  try {
    const before = snapshot(world);
    await fireTerminal(world, kind);
    return { before, after: snapshot(world) };
  } finally {
    world.close();
  }
}

interface KillRound {
  readonly k: number;
  readonly mid: ClosureSnapshot;
  readonly recovered: ClosureSnapshot;
}

/** 在第 k 个提交点杀进程；没杀到（提交点已走完）返回 null。 */
async function runKillRound(kind: TerminalKind, k: number): Promise<KillRound | null> {
  const world = await prepare();
  try {
    world.crashController.armAfterCommits(k);
    const killed = await fireTerminal(world, kind).then(
      () => false,
      (err: unknown) => {
        if (err instanceof SimulatedProcessKillError) return true;
        throw err;
      },
    );
    const killedInBackground = world.crashController.consumeKillError() !== null;
    world.crashController.disarm();
    if (!killed && !killedInBackground) return null;
    world.killAndRecreateHub();
    const mid = snapshot(world);
    await world.hub.start();
    return { k, mid, recovered: snapshot(world) };
  } finally {
    world.close();
  }
}

async function collectKillRounds(kind: TerminalKind): Promise<readonly KillRound[]> {
  const rounds: KillRound[] = [];
  for (let k = 1; k <= MAX_COMMIT_POINTS; k += 1) {
    const round = await runKillRound(kind, k);
    if (round === null) break;
    rounds.push(round);
  }
  return rounds;
}

for (const kind of ["escalated", "stopped_for_owner"] as const) {
  describe(`#266 3c③ 进入 ${kind} 的收口`, () => {
    it(`#266 3c③ 进入 ${kind} 后：该组 scope_locks 残留 0 行、pending/parked 收件箱 0 行、排队组获锁并收到 1 条 scope_lock_acquired`, async () => {
      const world = await prepare();
      try {
        expectPrepared(snapshot(world));
        expect(world.hub.getWorkGroup(FL.queuedWg)?.state).toBe("awaiting_scope_lock");
        await fireTerminal(world, kind);
        await world.hub.drain();
        const after = snapshot(world);
        expect(after.wgState).toBe(kind);
        expect(after.subTaskState).toBe(SUB_TASK_TERMINAL[kind]);
        expect(after.holderLockRows, "该组 scope_locks 残留行数").toBe(0);
        expect(after.holderPendingOrParked, "组内 pending/parked 收件箱行数").toBe(0);
        expect(after.queuedAcquiredEvents, "排队组收到的 scope_lock_acquired 条数").toBe(1);
        expect(scopeLockRowCount(world, FL.queuedWg), "排队组此时持锁").toBeGreaterThan(0);
        expect(world.hub.getWorkGroup(FL.queuedWg)?.state, "排队组收到 scope_lock_acquired 后按完整工作组规则开始执行").toBe("executing");
      } finally {
        world.close();
      }
    });

    it(`#266 3c③ 进入 ${kind} 时在任一提交点杀进程：被杀那一刻要么全没发生、要么放锁/清收件箱/晋升排队组全在同一事务里到位`, async () => {
      const { before, after } = await runBaseline(kind);
      expectPrepared(before);
      expect(after.wgState).toBe(kind);
      const rounds = await collectKillRounds(kind);
      expect(rounds.length, "至少在「事件落库」和「推进事务」两个提交点各杀到一次").toBeGreaterThanOrEqual(2);
      for (const r of rounds) {
        expect(r.mid, `提交点 ${String(r.k)}：被杀那一刻的库要么全无要么全有`).toEqual(r.mid.wgState === kind ? after : before);
        expect(r.recovered, `提交点 ${String(r.k)} 恢复后应与没被杀时一致`).toEqual(after);
      }
    });
  });
}
