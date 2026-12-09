// #266 3c⑦（范围锁）：同项目两组范围重叠，后申请的排队、不发 scope_lock_acquired；先到的组进任一终态，
// 同一事务里锁行删掉、排队组晋升并收到 1 条 scope_lock_acquired；不重叠的两组同时持有；崩溃恢复后锁行和事件不撕裂。
// 测试假定：HubService.requestScopeLock({ projectId, workGroupId, allowedPaths }) 在一个同步事务里判重叠并持有或排队，
// 持有时同事务给该组发 1 条 scope_lock_acquired；重叠按具体路径求交集（同目录不同文件不算重叠）；
// 锁存在 hub_scope_locks 表（带 work_group_id 列，持锁和排队的组都有行）；
// 放锁晋升经 3a 的 releaseScopeLockAndPromoteInTx 端口，中枢启动时自己登记（模拟环境不另传端口）。
import type { WorkGroupId } from "@orca-board/contract";
import { describe, expect, it } from "vitest";
import { countScopeLockRowsInDb } from "../../../adapters/sqlite/sqlite-scope-lock-test-fixture.ts";
import type { HubSimWorld } from "../hub-sim-driver.ts";
import { SimulatedProcessKillError } from "../hub-sim-crash-store.ts";
import {
  FL, FL_RELEASE_EFFECT_TRIGGER, FL_TERMINAL_TRIGGERS, createFastLaneStatesWorld, eventCountFor,
  fireFastLaneSubTaskEvent, requestScopeLock, startWithHolderAndQueued,
} from "../sim/hub-sim-fast-lane-states.ts";

const MAX_COMMIT_POINTS = 30;

interface LockSnapshot {
  readonly holderHasRows: boolean;
  readonly holderAcquired: number;
  readonly queuedHasRows: boolean;
  readonly queuedAcquired: number;
}

function hasRows(world: HubSimWorld, workGroupId: WorkGroupId): boolean {
  return countScopeLockRowsInDb(world.db, workGroupId) > 0;
}

function lockSnapshot(world: HubSimWorld): LockSnapshot {
  return {
    holderHasRows: hasRows(world, FL.wg),
    holderAcquired: eventCountFor(world, FL.wg, "scope_lock_acquired"),
    queuedHasRows: hasRows(world, FL.queuedWg),
    queuedAcquired: eventCountFor(world, FL.queuedWg, "scope_lock_acquired"),
  };
}

const HOLDER_AND_QUEUED: LockSnapshot = { holderHasRows: true, holderAcquired: 1, queuedHasRows: true, queuedAcquired: 0 };
const RELEASED_AND_PROMOTED: LockSnapshot = { holderHasRows: false, holderAcquired: 1, queuedHasRows: true, queuedAcquired: 1 };

interface KillRound {
  readonly k: number;
  readonly mid: LockSnapshot;
  readonly recovered: LockSnapshot;
}

/** 每一轮重新准备，在第 k 个提交点杀进程；被杀后看库（mid），再重启看恢复后的样子（recovered）。没杀到就停。 */
async function sweepCommitPoints(
  prepare: () => Promise<HubSimWorld>,
  step: (world: HubSimWorld) => Promise<unknown>,
): Promise<readonly KillRound[]> {
  const rounds: KillRound[] = [];
  for (let k = 1; k <= MAX_COMMIT_POINTS; k += 1) {
    const world = await prepare();
    try {
      world.crashController.armAfterCommits(k);
      const killed = await step(world).then(
        () => false,
        (err: unknown) => {
          if (err instanceof SimulatedProcessKillError) return true;
          throw err;
        },
      );
      const killedInBackground = world.crashController.consumeKillError() !== null;
      world.crashController.disarm();
      if (!killed && !killedInBackground) break;
      world.killAndRecreateHub();
      const mid = lockSnapshot(world);
      await world.hub.start();
      rounds.push({ k, mid, recovered: lockSnapshot(world) });
    } finally {
      world.close();
    }
  }
  return rounds;
}

async function startedWorldWithQueuedGroup(options: { readonly withReleaseEffectRule?: boolean } = {}): Promise<HubSimWorld> {
  const world = createFastLaneStatesWorld({ withQueuedWorkGroup: true, ...options });
  await world.hub.start();
  return world;
}

describe("#266 3c⑦ 范围锁申请：重叠排队、不重叠同时持有", () => {
  it("#266 3c⑦ 同项目两组范围重叠：先到的持有并收到 1 条 scope_lock_acquired，后申请的排队、不发 scope_lock_acquired", async () => {
    const world = await startedWorldWithQueuedGroup();
    try {
      await requestScopeLock(world, FL.wg, [FL.sharedPath, FL.holderOnlyPath]);
      await requestScopeLock(world, FL.queuedWg, [FL.sharedPath, FL.queuedOnlyPath]);
      expect(lockSnapshot(world)).toEqual(HOLDER_AND_QUEUED);
      expect(world.hub.getWorkGroup(FL.queuedWg)?.state, "排队的完整工作组仍停在 awaiting_scope_lock").toBe("awaiting_scope_lock");
    } finally {
      world.close();
    }
  });

  it("#266 3c⑦ 不重叠的两组同时持有（按具体路径求交集：同目录不同文件不算重叠），各收到 1 条 scope_lock_acquired", async () => {
    const world = await startedWorldWithQueuedGroup();
    try {
      await requestScopeLock(world, FL.wg, [FL.sharedPath]);
      await requestScopeLock(world, FL.queuedWg, [FL.sameDirOtherPath, FL.queuedOnlyPath]);
      expect(lockSnapshot(world)).toEqual({ holderHasRows: true, holderAcquired: 1, queuedHasRows: true, queuedAcquired: 1 });
      expect(world.hub.getWorkGroup(FL.queuedWg)?.state, "拿到锁的完整工作组按现有规则开始执行").toBe("executing");
    } finally {
      world.close();
    }
  });

  it("#266 3c⑦ 申请时逐个提交点杀进程：锁行与 scope_lock_acquired 同进同退，排队的组始终不收事件，重启后不变", async () => {
    const rounds = await sweepCommitPoints(startedWorldWithQueuedGroup, async (world) => {
      await requestScopeLock(world, FL.wg, [FL.sharedPath, FL.holderOnlyPath]);
      await requestScopeLock(world, FL.queuedWg, [FL.sharedPath, FL.queuedOnlyPath]);
    });
    expect(rounds.length, "两次申请至少各杀到一次").toBeGreaterThanOrEqual(2);
    for (const r of rounds) {
      expect(r.mid.holderAcquired, `提交点 ${String(r.k)}：先到组有锁行当且仅当收到 1 条事件`).toBe(r.mid.holderHasRows ? 1 : 0);
      expect(r.mid.queuedAcquired, `提交点 ${String(r.k)}：排队组不收事件`).toBe(0);
      expect(r.recovered, `提交点 ${String(r.k)}：重启后锁行和事件不变`).toEqual(r.mid);
    }
  });
});

const TERMINAL_CASES = [
  { kind: "escalated", trigger: FL_TERMINAL_TRIGGERS.escalated, wgState: "escalated", withReleaseEffectRule: false },
  { kind: "stopped_for_owner", trigger: FL_TERMINAL_TRIGGERS.stopped_for_owner, wgState: "stopped_for_owner", withReleaseEffectRule: false },
  { kind: "disbanded（规则声明放锁效果）", trigger: FL_RELEASE_EFFECT_TRIGGER, wgState: "disbanded", withReleaseEffectRule: true },
] as const;

for (const c of TERMINAL_CASES) {
  describe(`#266 3c⑦ 先到的组进 ${c.kind}`, () => {
    const prepare = (): Promise<HubSimWorld> =>
      startWithHolderAndQueued(createFastLaneStatesWorld({ withQueuedWorkGroup: true, withReleaseEffectRule: c.withReleaseEffectRule }));
    const fire = (world: HubSimWorld): Promise<unknown> => fireFastLaneSubTaskEvent(world, c.trigger, `fl266-lock-${c.wgState}`);

    it(`#266 3c⑦ 先到的组进 ${c.kind}：锁行删掉，排队组晋升持有并收到 1 条 scope_lock_acquired`, async () => {
      const world = await prepare();
      try {
        expect(lockSnapshot(world)).toEqual(HOLDER_AND_QUEUED);
        await fire(world);
        await world.hub.drain();
        expect(world.hub.getWorkGroup(FL.wg)?.state).toBe(c.wgState);
        expect(lockSnapshot(world)).toEqual(RELEASED_AND_PROMOTED);
        expect(world.hub.getWorkGroup(FL.queuedWg)?.state, "晋升的完整工作组按现有规则开始执行").toBe("executing");
      } finally {
        world.close();
      }
    });

    it(`#266 3c⑦ 先到的组进 ${c.kind} 时逐个提交点杀进程：被杀那一刻放锁与晋升要么全无要么全有，恢复后与没被杀一致`, async () => {
      const rounds = await sweepCommitPoints(prepare, fire);
      expect(rounds.length, "至少在「事件落库」和「推进事务」两个提交点各杀到一次").toBeGreaterThanOrEqual(2);
      for (const r of rounds) {
        expect([HOLDER_AND_QUEUED, RELEASED_AND_PROMOTED], `提交点 ${String(r.k)}：被杀那一刻不撕裂`).toContainEqual(r.mid);
        expect(r.recovered, `提交点 ${String(r.k)}：恢复后与没被杀一致`).toEqual(RELEASED_AND_PROMOTED);
      }
    });
  });
}
