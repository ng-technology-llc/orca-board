// #259 验收用：真中枢 + 真角色运行时 + 假 herdr 的模拟环境（虚拟时钟、可按点杀进程再重启）。
import { copyFileSync, existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { API_PREFIX, AgentIdSchema, type RoleKind } from "@orca-board/contract";
import { ORCA_HOME_ENV } from "@orca-board/host-runtime";
import { loadServerConfig } from "../../../../adapters/config.ts";
import type { HubStoragePort, StoredHubRole } from "../../../../adapters/sqlite-hub-types.ts";
import { createSqliteStoreBundle } from "../../../../adapters/sqlite-store-bundle.ts";
import type { StoragePort } from "../../../../adapters/sqlite-types.ts";
import { createAuthService } from "../../../auth-service.ts";
import { createHubService, type HubService } from "../../hub-service.ts";
import { SimClock, createSilentSimLogger } from "../../hub-sim-env.ts";
import { SimulatedProcessKillError } from "../../hub-sim-crash-store.ts";
import { expect, it } from "vitest";
import type { HubLimitsConfig, HubRoleRuntimePort } from "../../hub-types.ts";
import { buildRoleSlotKey } from "../../hub-wake-rules.ts";
import { createHubRoleRuntime, type HubRoleRuntimeService } from "../index.ts";
import { FakeHerdr } from "./fake-herdr-test-fixture.ts";
import { PROJECT_ID, WORK_GROUP_ID, buildBoardStub, buildHubPorts, withOverrides } from "./slot-world-wiring-test-fixture.ts";

export { PROJECT_ID, WORK_GROUP_ID };

export type KillSite = "before_credentials" | "before_instance_row" | "after_respawn_return" | "after_role_write_commit";

const BASE_LIMITS: HubLimitsConfig = {
  stuckAlarmMs: 30 * 60_000, maxWakesPerRole: 6, roleTimeoutMs: 6 * 3_600_000, maxBypassTurnsPerRole: 2,
  reconcileTimeoutMs: 5_000, maxActionRetries: 3, actionRetryBaseMs: 1_000, concurrencyWaitWarnMs: 10 * 60_000,
};

export interface CrashState {
  readonly site: KillSite;
  readonly dbFile: string;
  readonly herdr: FakeHerdr;
}

export interface SlotWorldOptions {
  readonly toml?: string;
  readonly limits?: Partial<HubLimitsConfig>;
}

type RespawnParams = Parameters<NonNullable<HubRoleRuntimePort["respawnLostRole"]>>[0];

function classify(result: unknown): string {
  if (typeof result === "object" && result !== null && "kind" in result && typeof result.kind === "string") return result.kind;
  return result === null || result === undefined ? "null" : "spawned";
}

export class SlotWorld {
  readonly clock = new SimClock();
  readonly root: string;
  readonly respawnCalls: RespawnParams[] = [];
  readonly outcomes: string[] = [];
  failStop = false;
  crash: CrashState | null = null;
  dbFile: string;
  herdr: FakeHerdr;
  store!: StoragePort;
  rawHubStore!: HubStoragePort;
  hub!: HubService;
  runtime!: HubRoleRuntimeService;
  private arm: KillSite | null = null;
  private txDepth = 0;
  private pendingCommitKill = false;
  private readonly oldStores: StoragePort[] = [];
  private snapshotSeq = 0;
  private readonly options: SlotWorldOptions;
  private seedSeq = 0;

  constructor(options: SlotWorldOptions = {}) {
    this.options = options;
    this.root = mkdtempSync(join(tmpdir(), "orca-259-"));
    this.dbFile = join(this.root, "hub-0.sqlite");
    this.herdr = new FakeHerdr(this.root);
    this.build();
  }

  get limits(): HubLimitsConfig {
    return { ...BASE_LIMITS, ...this.options.limits };
  }

  slotKey(role: RoleKind, issueNumber = 101): string {
    return buildRoleSlotKey({ projectId: PROJECT_ID, workGroupId: WORK_GROUP_ID, issueNumber, role });
  }

  private build(): void {
    const bundle = createSqliteStoreBundle({ dbFile: this.dbFile, backupsDir: join(this.root, "backups") });
    this.rawHubStore = bundle.store.hub;
    this.store = bundle.store;
    const logger = createSilentSimLogger();
    const now = (): Date => this.clock.now();
    const auth = createAuthService({
      store: this.store, logger, credentialFileStore: null, ownerTokenOverride: null, oneTimeCodeTtlSeconds: 60, now,
    });
    const storeForRuntime = withOverrides(this.store, {
      roleRuntime: withOverrides(this.store.roleRuntime, {
        upsertRoleInstance: (input: Parameters<StoragePort["roleRuntime"]["upsertRoleInstance"]>[0]) => {
          this.fire("before_instance_row");
          return this.store.roleRuntime.upsertRoleInstance(input);
        },
      }),
    });
    const authForRuntime = withOverrides(auth, {
      registerPreparedCredential: (input: Parameters<typeof auth.registerPreparedCredential>[0]) => {
        this.fire("before_credentials");
        return auth.registerPreparedCredential(input);
      },
    });
    this.runtime = createHubRoleRuntime({
      herdrDispatch: this.herdr.dispatchPort(), herdrClient: this.herdr.clientPort(this.root),
      boardService: buildBoardStub(this.herdr), authService: authForRuntime, store: storeForRuntime, logger,
      loadLiveConfig: () => loadServerConfig({
        env: { [ORCA_HOME_ENV]: this.root },
        readFileText: () => ((this.options.toml ?? "").length > 0 ? (this.options.toml ?? null) : null),
      }),
      getLocalApiBaseUrl: () => `http://127.0.0.1:1${API_PREFIX}`, resolveProjectCwd: () => this.root, now,
    });
    this.hub = createHubService({
      hubStore: this.hubStoreWithKillHooks(bundle.store.hub), stateWriter: bundle.stateWriter,
      runtime: this.runtimeWithTaps(), limits: this.limits, logger, now, scheduler: this.clock,
      ...buildHubPorts(this.herdr, now),
    });
  }

  private runtimeWithTaps(): HubRoleRuntimePort {
    const runtime = this.runtime;
    return new Proxy(runtime, {
      get: (target, prop) => {
        if (prop === "respawnLostRole") {
          return async (params: RespawnParams) => {
            this.respawnCalls.push(params);
            const result = await target.respawnLostRole?.(params);
            this.outcomes.push(classify(result));
            this.fire("after_respawn_return");
            return result;
          };
        }
        const value: unknown = Reflect.get(target, prop);
        if (typeof value !== "function") return value;
        if (typeof prop === "string" && prop.startsWith("stop") && prop !== "stopRole") {
          return (...args: unknown[]): unknown => {
            if (this.failStop) return Promise.reject(new Error("SIM_STOP_FAILED"));
            const result: unknown = value.apply(target, args);
            return result;
          };
        }
        const bound: unknown = value.bind(target);
        return bound;
      },
    });
  }

  private hubStoreWithKillHooks(hubStore: HubStoragePort): HubStoragePort {
    return withOverrides(hubStore, {
      runSyncTx: <T>(work: () => T): T => {
        this.txDepth += 1;
        let result: T;
        try {
          result = hubStore.runSyncTx(work);
        } catch (err: unknown) {
          this.pendingCommitKill = false;
          throw err;
        } finally {
          this.txDepth -= 1;
        }
        if (this.txDepth === 0 && this.pendingCommitKill) {
          this.pendingCommitKill = false;
          this.fire("after_role_write_commit");
        }
        return result;
      },
      upsertRole: (input: StoredHubRole) => {
        const before = hubStore.getRole(input.roleSlotKey);
        const saved = hubStore.upsertRole(input);
        if (this.arm === "after_role_write_commit" && before?.agentId === null && saved.agentId !== null) {
          if (this.txDepth === 0) this.fire("after_role_write_commit");
          else this.pendingCommitKill = true;
        }
        return saved;
      },
    });
  }

  armKill(site: KillSite): void {
    this.arm = site;
  }

  private fire(site: KillSite): void {
    if (this.arm !== site) return;
    this.arm = null;
    this.crash = { site, dbFile: this.snapshotDb(), herdr: this.herdr.clone() };
    throw new SimulatedProcessKillError(1, site);
  }

  /** 把当前库文件（含 WAL）原样拷一份，当作进程被杀那一刻磁盘上的样子。 */
  private snapshotDb(): string {
    this.snapshotSeq += 1;
    const target = join(this.root, `hub-snap-${String(this.snapshotSeq)}.sqlite`);
    for (const suffix of ["", "-wal"]) {
      if (existsSync(`${this.dbFile}${suffix}`)) copyFileSync(`${this.dbFile}${suffix}`, `${target}${suffix}`);
    }
    return target;
  }

  /** 跑一段会撞上杀进程注入点的动作；返回是否真的被杀了。 */
  async runUntilKilled(work: () => Promise<unknown>): Promise<boolean> {
    try {
      await work();
    } catch (err: unknown) {
      if (!(err instanceof SimulatedProcessKillError)) throw err;
    }
    return this.crash !== null;
  }

  /** 进程被杀后重启：库和假 herdr 回到被杀那一刻的样子，旧进程里没跑完的收尾一概不算数。 */
  restart(): void {
    const crash = this.crash;
    if (crash === null) throw new Error("restart_without_crash");
    this.clock.clearAll();
    this.hub.stop().catch((err: unknown) => {
      if (!(err instanceof SimulatedProcessKillError)) throw err;
    });
    this.oldStores.push(this.store);
    this.dbFile = crash.dbFile;
    this.herdr = crash.herdr;
    this.crash = null;
    this.arm = null;
    this.build();
  }

  seedWorkGroup(): void {
    this.hub.initWorkGroup({ workGroupId: WORK_GROUP_ID, projectId: PROJECT_ID, issueNumber: 101, track: "full", initialState: "executing" });
    this.hub.initSubTask({ workGroupId: WORK_GROUP_ID, issueNumber: 101, projectId: PROJECT_ID, initialState: "working" });
    this.hub.initLiaison(PROJECT_ID);
  }

  /** 登记一个「该跑、还没有实例」的中枢槽位。 */
  addSlot(role: RoleKind, issueNumber = 101): string {
    this.seedSeq += 1;
    const seeded = this.hub.registerRole({
      agentId: AgentIdSchema.parse(`m1:seed-${String(this.seedSeq)}`),
      projectId: PROJECT_ID, workGroupId: WORK_GROUP_ID, issueNumber, role,
    });
    this.rawHubStore.upsertRole({
      ...seeded, agentId: null, terminalId: null, desiredState: "running", confirmedState: "stopped",
      allowUnisolatedFallback: true,
    });
    return seeded.roleSlotKey;
  }

  /** 推进虚拟时钟：到点的计时器照常触发，随后整理一遍待办。 */
  async advance(deltaMs: number): Promise<void> {
    const due = this.clock.advanceBy(deltaMs).filter((timer) => !timer.cancelled);
    for (const timer of due) {
      timer.callback();
      await this.flushMicrotasks();
    }
    await this.hub.drain();
  }

  private async flushMicrotasks(): Promise<void> {
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
  }

  close(): void {
    this.clock.clearAll();
    this.store.close();
    for (const dead of this.oldStores) dead.close();
    rmSync(this.root, { recursive: true, force: true });
  }
}

// 其他验收测试文件会 import 本文件取模拟环境；下面这条是环境自检（每个引用方各带一份）。
it("#259 模拟环境自检：能建库、登记槽位、关闭，且退役表等新结构不依赖环境", () => {
  const world = new SlotWorld();
  try {
    world.seedWorkGroup();
    const key = world.addSlot("worker");
    expect(world.rawHubStore.getRole(key)?.desiredState).toBe("running");
  } finally {
    world.close();
  }
});
