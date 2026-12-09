// #283（237-5a）验收用：快车道接线后的中枢级模拟环境（世界本身；沿正常路径往前走的驱动在 hub-sim-fast-lane.ts）。
// 本单要新加的接口全在这一个文件里调用（测试只经这里），假定的名字和签名见提交说明「测试假定的导出名」：
//   createHubService({ ...原有选项, fastLane: { hubConfig, mergePort, githubRunApi, pushedCommits, resolveGithubRepo, resolveWorkerWorkdir } })
//   hub.startFastLane(caller, input) / hub.submitRoleReport(caller, input) / hub.decideMerge(caller, input)
// GitHub 只经两处假实现：合入走假的 FrontGateMergePort（rebaseMerge 的结局由测试编排），
// 只读取证走 4b 的假 GitHub（createFakeGithub），pulls/{pr} 的 merged / state / head 可由测试改写。
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AgentIdSchema, IdentitySchema, TerminalIdSchema,
  type AgentId, type HubTriggerEvent, type Identity, type RoleKind, type SubTaskState, type WorkGroupId,
} from "@orca-board/contract";
import { z } from "zod";
import { loadServerConfig } from "../../../adapters/config.ts";
import type { RebaseMergeInput, RebaseMergeOutcome } from "../../../adapters/front-gate/outbound-types.ts";
import type { HubStoragePort, StoredHubEvent } from "../../../adapters/sqlite-hub-types.ts";

import { createFakeGithub } from "../../front-gate/merge-gate/merge-gate-fake-github-test-fixture.ts";
import { FAKE_PR_NUMBER, FAKE_REPO, jsonResponse, type FakeApiRequest, type FakeApiResponse } from "../../front-gate/merge-gate/merge-gate-fake-shapes-test-fixture.ts";
import {
  HELPER_PATH, IMPL_PATH, SEALED_TEST_CONTENT, SEALED_TEST_PATH, baselineScenario, type GateScenario,
} from "../../front-gate/merge-gate/merge-gate-scenario-test-fixture.ts";
import { SimulatedProcessKillError } from "../hub-sim-crash-store.ts";
import { SIM_LIMITS } from "../hub-sim-driver.ts";
import {
  SIM_IDS, SimClock, createSilentSimLogger, makeTerminalState,
  toFactSnapshot, toHerdrSnapshot, type FakeTerminalState,
} from "../hub-sim-env.ts";
import { buildRoleSlotKey, createHubService, type CreateHubServiceOptions, type HubCoalescedWakeBatch, type HubGitHubWorkItemSnapshot, type HubRoleRuntimePort, type HubService } from "../index.ts";

export { FAKE_PR_NUMBER, HELPER_PATH, IMPL_PATH, SEALED_TEST_CONTENT, SEALED_TEST_PATH };

const AnyRecord = z.record(z.string(), z.unknown());

/** 停旧中枢：只容忍模拟杀进程，别的错照抛。 */
function stopQuietly(hub: HubService): void {
  void hub.stop().catch((err: unknown) => { if (!(err instanceof SimulatedProcessKillError)) throw err; });
}

export const FL283 = { issue: 2830, wgIssueForFull: 2831 } as const;
export const OWNER: Identity = IdentitySchema.parse({ kind: "owner" });
export const FROZEN_PATHS: readonly string[] = [IMPL_PATH, SEALED_TEST_PATH, HELPER_PATH];
/** 非终态、非 merging 的小工单状态（5a⑨/⑩ 逐个枚举；halted 是熔断挂起态，不算在内，理由见提交说明）。 */
export const NON_TERMINAL_NON_MERGING: readonly SubTaskState[] = [
  "queued", "awaiting_acceptance_tests", "working", "awaiting_ci", "awaiting_verification", "awaiting_merge",
  "awaiting_owner_merge_approval", "rework_required", "diagnosing",
];

/** 开库由测试文件传进来（存储组装只许测试文件和组合根引用，ADR 0022 边界）；同一个 dbFile 再开一次就是「重启后」。 */
type HubStateWritePort = CreateHubServiceOptions["stateWriter"];

export interface SimStoreHandle {
  readonly store: { readonly hub: HubStoragePort; close(): void };
  readonly stateWriter: HubStateWritePort;
}
type OpenSimStore = (options: { readonly dbFile: string; readonly backupsDir: string; readonly now: () => Date }) => SimStoreHandle;

export interface FastLaneSimOptions {
  readonly openStore: OpenSimStore;
  readonly withFastLane?: boolean;
  readonly autoMergeEnabled?: boolean;
  readonly budgetLimitTokens?: number;
  readonly maxMergeTransientRetries?: number;
  readonly maxInspectTransientRetries?: number;
}

export interface RecordedSpawn { readonly role: RoleKind; readonly roleSlotKey: string; readonly spawnReason: string | null; readonly agentId: AgentId }
export interface PullOverride { merged?: boolean; state?: string; headSha?: string; mergeable?: boolean; mergeableState?: string }

type MergeScript = (input: RebaseMergeInput, attempt: number) => RebaseMergeOutcome;

export function roleIdentity(role: RoleKind, workGroupId: WorkGroupId, issueNumber: number = FL283.issue): Identity {
  return IdentitySchema.parse({ kind: "role", role, machineCode: "m1", projectId: SIM_IDS.projectId, workGroupId, issueNumber });
}

/** 接口返回值两种写法都认：直接返回结果，或 { ok, output } / { ok: false, ... }；抛错算拒绝。 */
export function describeValue(value: unknown): string {
  return value instanceof Error ? `${value.name}: ${value.message}` : JSON.stringify(value);
}

export interface CallOutcome { readonly accepted: boolean; readonly value: unknown }

export async function outcomeOf(call: () => Promise<unknown>): Promise<CallOutcome> {
  try {
    const res: unknown = await call();
    if (typeof res === "object" && res !== null && "ok" in res) {
      if (res.ok === false) return { accepted: false, value: res };
      return { accepted: true, value: "output" in res ? res.output : res };
    }
    return { accepted: true, value: res };
  } catch (err: unknown) {
    if (err instanceof SimulatedProcessKillError) throw err;
    return { accepted: false, value: err };
  }
}

async function flush(): Promise<void> {
  for (let i = 0; i < 4; i += 1) await new Promise<void>((resolve) => { setImmediate(resolve); });
}

export class FastLaneSim {
  readonly clock = new SimClock();
  readonly scenario: GateScenario = baselineScenario();
  readonly pull: PullOverride = {};
  readonly githubCalls: string[] = [];
  githubFault: ((req: FakeApiRequest) => FakeApiResponse | null) | null = null;
  readonly mergeCalls: RebaseMergeInput[] = [];
  mergeScript: MergeScript = (input) => { this.pull.merged = true; return { kind: "merged", mergedSha: input.expectedHeadSha }; };
  readonly spawns: RecordedSpawn[] = [];
  readonly stops: AgentId[] = [];
  readonly wakes: HubCoalescedWakeBatch[] = [];
  readonly terminals = new Map<AgentId, FakeTerminalState>();
  githubSnapshot: HubGitHubWorkItemSnapshot[] = [];
  /** 临时根目录：库文件、备份目录、工人工作目录都在里面。 */
  readonly root = mkdtempSync(join(tmpdir(), "orca-283-sim-"));
  readonly workdir = join(this.root, "worker");
  readonly dbFile = join(this.root, "hub.sqlite");
  killed = false;
  wg: WorkGroupId | null = null;
  repo: HubStoragePort;
  stateWriter: HubStateWritePort;
  private store: SimStoreHandle["store"];
  hub: HubService;
  private readonly options: FastLaneSimOptions;
  private spawnSeq = 0;
  private readonly deadStores: SimStoreHandle["store"][] = [];

  constructor(options: FastLaneSimOptions) {
    this.options = options;
    mkdirSync(this.workdir);
    const bundle = this.openStore();
    this.store = bundle.store; this.repo = bundle.store.hub; this.stateWriter = bundle.stateWriter;
    this.hub = this.buildHub();
  }

  private openStore(): SimStoreHandle {
    return this.options.openStore({ dbFile: this.dbFile, backupsDir: join(this.root, "backups"), now: () => this.clock.now() });
  }

  get headSha(): string { return this.scenario.state.headSha; }

  hubConfig(): Record<string, unknown> {
    const defaults = loadServerConfig({ env: { ORCA_HOME: "/virtual/orca-home-283" }, readFileText: () => null }).hub;
    return {
      ...defaults,
      budget_limit_tokens: this.options.budgetLimitTokens ?? 1_000_000,
      fast_track_max_files: 3,
      max_merge_transient_retries: this.options.maxMergeTransientRetries ?? 5,
      max_inspect_transient_retries: this.options.maxInspectTransientRetries ?? 5,
      auto_merge_enabled: this.options.autoMergeEnabled ?? false,
      merge_gate_required_checks: this.scenario.requiredChecks,
    };
  }

  private githubRunApi(req: FakeApiRequest): Promise<FakeApiResponse> {
    this.githubCalls.push(`${req.method} ${req.path}`);
    const faulted = this.githubFault?.(req) ?? null;
    if (faulted !== null) return Promise.resolve(faulted);
    return createFakeGithub(this.scenario.state).runApi(req).then((res) => this.patchPull(req, res));
  }

  private patchPull(req: FakeApiRequest, res: FakeApiResponse): FakeApiResponse {
    if (!/\/pulls\/\d+$/u.test(req.path.split("?")[0] ?? "") || res.kind !== "response") return res;
    const body = { ...AnyRecord.parse(res.body) };
    if (this.pull.merged !== undefined) body["merged"] = this.pull.merged;
    if (this.pull.merged === true) body["state"] = "closed";
    if (this.pull.state !== undefined) body["state"] = this.pull.state;
    if (this.pull.mergeable !== undefined) body["mergeable"] = this.pull.mergeable;
    if (this.pull.mergeableState !== undefined) body["mergeable_state"] = this.pull.mergeableState;
    if (this.pull.headSha !== undefined) body["head"] = { ...AnyRecord.parse(body["head"]), sha: this.pull.headSha };
    return jsonResponse(res.status, body, res.headers);
  }

  private spawnTerminal(role: RoleKind): AgentId {
    this.spawnSeq += 1;
    const agentId = AgentIdSchema.parse(`m1:fl283-${role}-${String(this.spawnSeq)}`);
    this.terminals.set(agentId, makeTerminalState(agentId, this.clock.nowMsValue(), "idle"));
    return agentId;
  }

  private runtimePort(): HubRoleRuntimePort {
    return {
      dispatchWake: (batch) => {
        this.wakes.push(batch);
        const term = this.terminals.get(batch.targetAgentId);
        if (term !== undefined && term.alive) {
          term.status = "working"; term.busy = true; term.turn += 1;
          term.statusChangedAtMs = this.clock.nowMsValue(); term.conversationLastWriteMs = this.clock.nowMsValue();
          term.readWakeIds.add(batch.wakeId);
        }
        return Promise.resolve({ delivered: true });
      },
      confirmWakeRead: ({ agentId, wakeId }) => Promise.resolve(this.terminals.get(agentId)?.readWakeIds.has(wakeId) === true),
      stopRoleForBreaker: (params) => {
        this.stops.push(params.agentId);
        const term = this.terminals.get(params.agentId);
        if (term !== undefined) { term.alive = false; term.busy = false; }
        return Promise.resolve();
      },
      respawnLostRole: (params) => {
        const agentId = this.spawnTerminal(params.role);
        this.spawns.push({ role: params.role, roleSlotKey: params.roleSlotKey, spawnReason: params.spawnReason ?? null, agentId });
        return Promise.resolve({ kind: "spawned" as const, agentId, terminalId: TerminalIdSchema.parse(agentId), initialTurn: 0 });
      },
      getAgentRuntimeSnapshot: (agentId) => {
        const t = this.terminals.get(agentId);
        return t === undefined || !t.alive ? null : { agentId, terminalId: t.terminalId, status: t.status, busy: t.busy, turn: t.turn, statusChangedAtMs: t.statusChangedAtMs };
      },
    };
  }

  private buildHub(): HubService {
    const base = {
      hubStore: this.repo, stateWriter: this.stateWriter, runtime: this.runtimePort(), limits: SIM_LIMITS,
      logger: createSilentSimLogger(), now: () => this.clock.now(), scheduler: this.clock,
      factProbe: { probeAgentFacts: (p: { readonly agentId: AgentId }) => Promise.resolve(toFactSnapshot(this.terminals.get(p.agentId))) },
      externalSnapshot: {
        fetchHerdrSnapshot: () => Promise.resolve({ seq: 10, terminals: [...this.terminals.values()].map(toHerdrSnapshot) }),
        fetchGitHubSnapshot: () => Promise.resolve(this.githubSnapshot),
      },
    };
    if (this.options.withFastLane === false) return createHubService(base);
    return createHubService({
      ...base,
      fastLane: {
        hubConfig: this.hubConfig(),
        mergePort: {
          rebaseMerge: (input: RebaseMergeInput): Promise<RebaseMergeOutcome> => {
            this.mergeCalls.push(input);
            return Promise.resolve(this.mergeScript(input, this.mergeCalls.length));
          },
        },
        githubRunApi: (req: FakeApiRequest) => this.githubRunApi(req),
        pushedCommits: { getPushedCommit: (sha: string) => this.scenario.registered.find((row) => row.sha === sha) ?? null },
        resolveGithubRepo: () => FAKE_REPO,
        resolveWorkerWorkdir: () => this.workdir,
      },
    });
  }

  /** 吞掉模拟杀进程（记下 killed），其余错误照抛。 */
  private async guard(work: () => Promise<unknown>): Promise<void> {
    try { await work(); } catch (err: unknown) {
      if (err instanceof SimulatedProcessKillError) { this.killed = true; return; }
      throw err;
    }
  }

  async start(): Promise<void> { await this.hub.start(); await this.settle(); }

  /** 不动时钟：把到点的定时器和执行器动作跑完。 */
  async settle(rounds = 12): Promise<void> {
    for (let i = 0; i < rounds && !this.killed; i += 1) {
      for (const t of this.clock.advanceBy(0)) if (!t.cancelled) t.callback();
      await flush();
      await this.guard(() => this.hub.drain());
      await flush();
    }
  }

  /** 按步推进虚拟时钟（退避重试、闹钟都靠它），每步跑完到点的事。 */
  async advance(steps: number, stepMs = 60_000, stopWhen?: () => boolean): Promise<void> {
    for (let i = 0; i < steps && !this.killed; i += 1) {
      if (stopWhen?.() === true) return;
      this.clock.advanceBy(stepMs).forEach((t) => { if (!t.cancelled) t.callback(); });
      await flush();
      await this.settle(3);
    }
  }

  /** 模拟进程被杀后重启：同一个库文件重新打开（已提交的都在），中枢按同一套假实现重建并重新对齐。 */
  async restartAfterKill(): Promise<void> {
    this.clock.clearAll();
    stopQuietly(this.hub);
    this.deadStores.push(this.store);
    const bundle = this.openStore();
    this.store = bundle.store; this.repo = bundle.store.hub; this.stateWriter = bundle.stateWriter;
    this.killed = false;
    this.hub = this.buildHub();
    await this.start();
  }

  requireWg(): WorkGroupId { if (this.wg === null) throw new Error("work group not started"); return this.wg; }
  subTaskState(): string { return this.hub.getSubTask(this.requireWg(), FL283.issue)?.state ?? "missing"; }
  wgState(): string { return this.hub.getWorkGroup(this.requireWg())?.state ?? "missing"; }
  slotKey(role: RoleKind): string { return buildRoleSlotKey({ projectId: SIM_IDS.projectId, workGroupId: this.requireWg(), issueNumber: FL283.issue, role }); }

  events(triggerEvent?: HubTriggerEvent): readonly StoredHubEvent[] {
    return (["pending", "processed", "halted", "archived"] as const)
      .flatMap((s) => this.repo.listEventsByStatus(s))
      .filter((e) => e.workGroupId === this.wg && (triggerEvent === undefined || e.triggerEvent === triggerEvent));
  }

  /** 强制把小工单改到某状态（只用于造前提；headSha 仍须先经 worker_completed 写入）。 */
  forceSubTaskState(state: SubTaskState, workGroupId: WorkGroupId = this.requireWg(), issueNumber: number = FL283.issue): void {
    const st = this.repo.getSubTask(workGroupId, issueNumber);
    if (st === null) throw new Error("sub task missing");
    this.stateWriter.runSyncTx(() => {
      this.stateWriter.updateSubTask({ ...st, state, desiredAction: null, updatedAt: this.clock.now().toISOString() });
    });
  }

  close(): void {
    this.clock.clearAll();
    for (const dead of this.deadStores.splice(0)) dead.close();
    this.store.close(); rmSync(this.root, { recursive: true, force: true });
  }
}

export function killAfterMergeSucceeded(sim: FastLaneSim): MergeScript {
  return () => { sim.pull.merged = true; throw new SimulatedProcessKillError(0, "after_put_merge_before_record"); };
}
