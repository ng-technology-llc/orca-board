import type { AgentId, AgentSummary, BoardEvent, Identity, ListAgentsOutput, MachineCode, MarkAgentReadOutput, ProjectGroup, ProjectSummary } from "@orca-board/contract";
import type { KnownCommandRule } from "../adapters/config-schema.ts";
import type { HerdrClientPort, HerdrFactEvent, HerdrSnapshotPayload, HerdrTerminal } from "../adapters/herdr-types.ts";
import type { ServerLogger } from "../adapters/logger.ts";
import type { ProjectResolverPort } from "../adapters/project-resolver.ts";
import type { StoragePort } from "../adapters/sqlite-store.ts";
import { createActivityThrottler, type ActivityThrottler } from "./activity-throttler.ts";
import { recognizeAgentProvider } from "./agent-recognition.ts";
import { applyFactEventToTerminal, buildScopedIds, durableSummaryEquals, filterProjectGroupsForIdentity, isLocalMachineCode, parseHerdrAddress, projectSummaryEquals } from "./board-helpers.ts";
import { MachineRegistry, loadActiveCrashEntries, type MachineRuntimeInfo, type PublishedEntry } from "./board-machine-registry.ts";
import { projectFinishedTerminal, projectLiveTerminal } from "./board-reconciler.ts";
import type { BoardEventBus } from "./event-bus.ts";
import { createStatusClearTracker, type StatusClearTracker } from "./status-clear-tracker.ts";
import { groupAndSortAgents } from "./status-calculator.ts";

const REMOTE_LIST_SAFE_DURATION_MS = 2500;
const DEFAULT_STATUS_CLEAR_GRACE_MS = 1000;

interface BoardServiceOptions {
  readonly herdrClient: HerdrClientPort;
  readonly projectResolver: ProjectResolverPort;
  readonly store: StoragePort;
  readonly eventBus: BoardEventBus;
  readonly logger: ServerLogger;
  readonly activityThrottleMs: number;
  readonly crashedAgentRetentionHours: number;
  readonly machinePollIntervalMs: number;
  readonly statusClearGraceMs?: number;
  readonly extraKnownCommands?: readonly KnownCommandRule[];
  readonly now?: () => Date;
}

type MarkReadResult = { readonly ok: true; readonly output: MarkAgentReadOutput } | { readonly ok: false; readonly code: "AGENT_NOT_FOUND" };

export interface BoardService {
  start(): Promise<void>;
  stop(): Promise<void>;
  listAgents(identity: Identity): ListAgentsOutput;
  markAgentRead(agentId: AgentId, upToTurn?: number): MarkReadResult;
  subscribeEvents(afterSeq: number | undefined, signal?: AbortSignal): AsyncGenerator<BoardEvent, void, void>;
  listMachineStates(): readonly MachineRuntimeInfo[];
  pollMachinesOnce(): Promise<void>;
  pruneExpiredCrashesOnce(): void;
}

class BoardServiceImpl implements BoardService {
  private readonly options: BoardServiceOptions;
  private readonly now: () => Date;
  private readonly throttler: ActivityThrottler;
  private readonly statusClearTracker: StatusClearTracker;
  private readonly machines: MachineRegistry;
  private readonly terminalsByAddress = new Map<string, HerdrTerminal>();
  private readonly addressByAgentId = new Map<AgentId, string>();
  private readonly publishedByAgentId = new Map<AgentId, PublishedEntry>();
  private readonly activitiesByAgentId = new Map<AgentId, string | null>();
  private readonly projectsById = new Map<string, ProjectSummary>();
  private readonly preRestartAgentIds = new Set<AgentId>();
  private workQueue: Promise<void> = Promise.resolve();
  private machinePollTimer: NodeJS.Timeout | null = null;
  private crashPruneTimer: NodeJS.Timeout | null = null;

  constructor(options: BoardServiceOptions) {
    this.options = options;
    this.now = options.now ?? (() => new Date());
    this.machines = new MachineRegistry(options.store);
    this.statusClearTracker = createStatusClearTracker({
      graceMs: options.statusClearGraceMs ?? DEFAULT_STATUS_CLEAR_GRACE_MS,
      onExpire: (addr) => {
        this.scheduleWork(async () => {
          const latest = this.terminalsByAddress.get(addr);
          if (!this.statusClearTracker.isClosed() && latest !== undefined && latest.state === "live" && latest.status === null) await this.reconcileTerminal(latest);
        });
      },
    });
    this.throttler = createActivityThrottler({
      throttleMs: options.activityThrottleMs,
      now: () => this.now().getTime(),
      emit: (agentId, activity) => { this.options.eventBus.publishActivity(agentId, activity); },
    });
    for (const rec of options.store.listAgentRecords()) this.preRestartAgentIds.add(rec.agentId);
    for (const restored of loadActiveCrashEntries(options.store, this.now().toISOString())) {
      this.projectsById.set(restored.entry.project.id, restored.entry.project);
      this.publishedByAgentId.set(restored.agentId, restored.entry);
    }
  }

  private enqueueWork(work: () => Promise<void>): Promise<void> {
    const run = this.workQueue.then(work, work);
    this.workQueue = run.catch((err: unknown) => { this.options.logger.error("board_work_queue_failed", { error: err }); });
    return run;
  }

  private scheduleWork(work: () => Promise<void>): void {
    this.enqueueWork(work).catch((err: unknown) => { this.options.logger.error("board_work_queue_unhandled", { error: err }); });
  }

  private recognizeProviderFor(terminal: HerdrTerminal, agentId: AgentId) {
    return recognizeAgentProvider({
      terminal,
      persistedProvider: this.options.store.getAgentRecord(agentId)?.provider ?? null,
      ...(this.options.extraKnownCommands !== undefined ? { extraCommands: this.options.extraKnownCommands } : {}),
    });
  }

  private isRecognizedAgentTerminal(terminal: HerdrTerminal): boolean {
    const info = this.machines.resolveForAddress(terminal.address);
    if (info === null) return false;
    return this.recognizeProviderFor(terminal, buildScopedIds(info.machineCode, parseHerdrAddress(terminal.address).rawLocalId).agentId) !== null;
  }

  private removeAgentsForMachine(machineCode: MachineCode): void {
    const ids = new Set<AgentId>();
    for (const [id, entry] of this.publishedByAgentId.entries()) if (entry.summary.machineCode === machineCode) ids.add(id);
    for (const id of [...this.addressByAgentId.keys(), ...this.preRestartAgentIds]) if (id.startsWith(`${machineCode}:`)) ids.add(id);
    for (const id of ids) this.removeByAgentId(id, true, true);
  }

  private removeByAgentId(agentId: AgentId, deletePersisted: boolean, dropTerminal = false): void {
    this.throttler.cancel(agentId);
    this.activitiesByAgentId.delete(agentId);
    this.preRestartAgentIds.delete(agentId);
    const addr = this.addressByAgentId.get(agentId);
    if (addr !== undefined) {
      this.statusClearTracker.cancel(addr);
      if (dropTerminal) { this.addressByAgentId.delete(agentId); this.terminalsByAddress.delete(addr); }
    }
    const existing = this.publishedByAgentId.get(agentId);
    const persisted = this.options.store.getAgentRecord(agentId);
    if (deletePersisted) this.options.store.deleteAgentRecord(agentId);
    if (existing !== undefined) this.publishedByAgentId.delete(agentId);
    const projectId = existing?.summary.projectId ?? persisted?.lastProjectId ?? null;
    if (projectId !== null && (existing !== undefined || persisted !== null)) {
      this.options.eventBus.publishDurable({ kind: "agent_removed", serverTime: this.now().toISOString(), agentId, projectId });
    }
  }

  private async reconcileTerminal(terminal: HerdrTerminal): Promise<AgentId | null> {
    let machineInfo = this.machines.resolveForAddress(terminal.address);
    if (machineInfo === null) {
      await this.syncMachinesFromHerdr();
      machineInfo = this.machines.resolveForAddress(terminal.address);
      if (machineInfo === null) return null;
    }
    const { agentId, terminalId } = buildScopedIds(machineInfo.machineCode, parseHerdrAddress(terminal.address).rawLocalId);
    const prevAddr = this.addressByAgentId.get(agentId);
    if (prevAddr !== undefined && prevAddr !== terminal.address) {
      this.statusClearTracker.cancel(prevAddr);
      this.terminalsByAddress.delete(prevAddr);
    }
    this.terminalsByAddress.set(terminal.address, terminal);
    this.addressByAgentId.set(agentId, terminal.address);
    this.preRestartAgentIds.delete(agentId);
    const provider = this.recognizeProviderFor(terminal, agentId);
    if (provider === null) { this.removeByAgentId(agentId, true, false); return agentId; }
    const nowDate = this.now();
    const shared = { terminal, machineInfo, agentId, terminalId, provider, projectResolver: this.options.projectResolver, store: this.options.store };
    const outcome =
      terminal.state === "finished"
        ? await projectFinishedTerminal({ ...shared, nowDate, crashedAgentRetentionHours: this.options.crashedAgentRetentionHours })
        : await projectLiveTerminal({ ...shared, prevSummary: this.publishedByAgentId.get(agentId)?.summary, nowIso: nowDate.toISOString() });
    if (outcome.action === "remove") this.removeByAgentId(agentId, outcome.deletePersisted, false);
    else this.publishIfChanged(outcome.summary, outcome.project, outcome.activity);
    return agentId;
  }

  private publishIfChanged(summary: AgentSummary, project: ProjectSummary, activity: string | null): void {
    this.projectsById.set(project.id, project);
    const prevEntry = this.publishedByAgentId.get(summary.id);
    const prevActivity = this.activitiesByAgentId.get(summary.id) ?? null;
    this.activitiesByAgentId.set(summary.id, activity);
    this.publishedByAgentId.set(summary.id, { summary, project });

    const durableChanged =
      prevEntry === undefined || !durableSummaryEquals(prevEntry.summary, summary) || !projectSummaryEquals(prevEntry.project, project);
    if (durableChanged) {
      this.throttler.cancel(summary.id);
      this.options.eventBus.publishDurable({ kind: "agent_upserted", serverTime: this.now().toISOString(), project, agent: summary }, activity);
      return;
    }
    if (prevActivity !== activity) this.throttler.schedule(summary.id, activity, summary.status !== "working");
  }

  private canPruneMissingMachine(code: MachineCode, snapshot: HerdrSnapshotPayload, seenMachines: ReadonlySet<MachineCode>): boolean {
    if (isLocalMachineCode(code)) return true;
    const info = this.machines.getByCode(code);
    if (info === undefined || info.state !== "connected") return false;
    return seenMachines.has(code) || (snapshot.source !== "missed" && snapshot.listDurationMs !== undefined && snapshot.listDurationMs < REMOTE_LIST_SAFE_DURATION_MS);
  }

  private resolveMissingMachineCode(agentId: AgentId): MachineCode | undefined {
    const known = this.publishedByAgentId.get(agentId)?.summary.machineCode ?? this.options.store.getAgentRecord(agentId)?.machineCode;
    if (known !== undefined) return known;
    const addr = this.addressByAgentId.get(agentId);
    return addr !== undefined ? this.machines.resolveForAddress(addr)?.machineCode : undefined;
  }

  private pruneMissingAfterSnapshot(snapshot: HerdrSnapshotPayload, seenAgentIds: ReadonlySet<AgentId>, seenMachines: ReadonlySet<MachineCode>): void {
    const candidates = new Set<AgentId>([...this.publishedByAgentId.keys(), ...this.preRestartAgentIds, ...this.addressByAgentId.keys()]);
    for (const agentId of candidates) {
      if (seenAgentIds.has(agentId)) continue;
      const code = this.resolveMissingMachineCode(agentId);
      if (code !== undefined && this.canPruneMissingMachine(code, snapshot, seenMachines)) this.removeByAgentId(agentId, true, true);
    }
  }

  private async applySnapshotInternal(snapshot: HerdrSnapshotPayload): Promise<void> {
    if (snapshot.machines.length > 0 || snapshot.source !== "missed") {
      const diff = this.machines.sync(snapshot.machines, this.now().toISOString(), snapshot.source !== "missed");
      this.options.logger.registerRemoteMachines(diff.sanitizerEntries);
      for (const code of diff.removedCodes) this.removeAgentsForMachine(code);
    }
    const seenAgentIds = new Set<AgentId>();
    const seenMachines = new Set<MachineCode>();
    for (const terminal of snapshot.terminals) {
      const info = this.machines.resolveForAddress(terminal.address);
      if (info !== null && this.statusClearTracker.shouldDeferSnapshot(terminal, () => this.isRecognizedAgentTerminal(terminal))) {
        this.terminalsByAddress.set(terminal.address, terminal);
        seenAgentIds.add(buildScopedIds(info.machineCode, parseHerdrAddress(terminal.address).rawLocalId).agentId);
        seenMachines.add(info.machineCode);
        continue;
      }
      const agentId = await this.reconcileTerminal(terminal);
      if (agentId === null) continue;
      seenAgentIds.add(agentId);
      const resolved = info ?? this.machines.resolveForAddress(terminal.address);
      if (resolved !== null) seenMachines.add(resolved.machineCode);
    }
    this.pruneMissingAfterSnapshot(snapshot, seenAgentIds, seenMachines);
    this.preRestartAgentIds.clear();
    this.pruneExpiredCrashesOnce();
  }

  private async applyEventInternal(event: HerdrFactEvent): Promise<void> {
    if (event.terminal === null) return;
    if (event.type === "removed") {
      this.statusClearTracker.cancel(event.terminal);
      const info = this.machines.resolveForAddress(event.terminal);
      if (info !== null) this.removeByAgentId(buildScopedIds(info.machineCode, parseHerdrAddress(event.terminal).rawLocalId).agentId, true, true);
      this.terminalsByAddress.delete(event.terminal);
      return;
    }
    const updated = applyFactEventToTerminal(this.terminalsByAddress.get(event.terminal), event);
    if (updated === null) return;
    if (this.statusClearTracker.tryDeferEvent(event.type, updated, () => this.isRecognizedAgentTerminal(updated))) {
      this.terminalsByAddress.set(event.terminal, updated);
      return;
    }
    await this.reconcileTerminal(updated);
  }

  private async syncMachinesFromHerdr(): Promise<boolean> {
    if (!this.options.herdrClient.isConnected()) return false;
    const diff = this.machines.sync(await this.options.herdrClient.listMachines(), this.now().toISOString(), true);
    this.options.logger.registerRemoteMachines(diff.sanitizerEntries);
    for (const code of diff.removedCodes) this.removeAgentsForMachine(code);
    return diff.reconnectedCodes.length > 0 || diff.renamedCodes.length > 0;
  }

  async start(): Promise<void> {
    await this.options.herdrClient.start({
      onSnapshot: (snapshot) => this.enqueueWork(() => this.applySnapshotInternal(snapshot)),
      onEvent: (event) => this.enqueueWork(() => this.applyEventInternal(event)),
    });
    this.machinePollTimer = setInterval(() => {
      void this.pollMachinesOnce().catch((err: unknown) => { this.options.logger.debug("machine_poll_failed", { error: err }); });
    }, this.options.machinePollIntervalMs);
    this.crashPruneTimer = setInterval(() => { this.pruneExpiredCrashesOnce(); }, 60_000);
  }

  async stop(): Promise<void> {
    if (this.machinePollTimer !== null) { clearInterval(this.machinePollTimer); this.machinePollTimer = null; }
    if (this.crashPruneTimer !== null) { clearInterval(this.crashPruneTimer); this.crashPruneTimer = null; }
    this.statusClearTracker.close();
    await this.options.herdrClient.close();
    await this.workQueue;
    this.statusClearTracker.close();
    this.throttler.close();
    this.options.eventBus.closeAllSubscribers();
  }

  private buildOwnerProjectGroups(): ProjectGroup[] {
    const summaries = [...this.publishedByAgentId.values()].map((e) => ({ ...e.summary, activity: this.activitiesByAgentId.get(e.summary.id) ?? null }));
    return groupAndSortAgents(this.projectsById, summaries);
  }

  listAgents(identity: Identity): ListAgentsOutput {
    return { serverTime: this.now().toISOString(), latestSeq: this.options.eventBus.getLatestSeq(), projects: filterProjectGroupsForIdentity(this.buildOwnerProjectGroups(), identity) };
  }

  markAgentRead(agentId: AgentId, upToTurn?: number): MarkReadResult {
    const entry = this.publishedByAgentId.get(agentId);
    const record = this.options.store.getAgentRecord(agentId);
    if (entry === undefined || record === null) return { ok: false, code: "AGENT_NOT_FOUND" };
    const nextRead = Math.max(record.readUpToTurn, upToTurn ?? Math.max(entry.summary.turnSeq, 1));
    const nowIso = this.now().toISOString();
    this.options.store.updateAgentReadUpToTurn(agentId, nextRead, nowIso);
    let nextSummary = entry.summary;
    let changed = false;
    if (entry.summary.status === "new_reply" && nextRead >= Math.max(entry.summary.turnSeq, 1)) {
      nextSummary = { ...entry.summary, status: "idle", waitingKind: null, statusSince: nowIso };
      changed = true;
      this.publishIfChanged(nextSummary, entry.project, this.activitiesByAgentId.get(agentId) ?? null);
    }
    this.options.logger.operation("agent_marked_read", { agentId, readUpToTurn: nextRead, changed });
    return { ok: true, output: { agentId, readUpToTurn: nextRead, status: nextSummary.status, changed } };
  }

  subscribeEvents(afterSeq: number | undefined, signal?: AbortSignal): AsyncGenerator<BoardEvent, void, void> {
    return this.options.eventBus.subscribe(afterSeq, { getSnapshotProjects: () => this.buildOwnerProjectGroups(), getLiveActivities: () => new Map(this.activitiesByAgentId) }, signal);
  }

  listMachineStates(): readonly MachineRuntimeInfo[] { return this.machines.list(); }

  async pollMachinesOnce(): Promise<void> {
    await this.enqueueWork(async () => {
      if (!(await this.syncMachinesFromHerdr())) return;
      const startedMs = Date.now();
      const listed = await this.options.herdrClient.listTerminals(true);
      await this.applySnapshotInternal({ source: "reconnect", seq: this.options.eventBus.getLatestSeq(), terminals: listed.terminals, machines: listed.machines, listDurationMs: Date.now() - startedMs });
    });
  }

  pruneExpiredCrashesOnce(): void {
    const nowIso = this.now().toISOString();
    for (const record of this.options.store.listAgentRecords()) {
      if (record.crashExpiresAt !== null && record.crashExpiresAt <= nowIso) this.removeByAgentId(record.agentId, true);
    }
  }
}

export function createBoardService(options: BoardServiceOptions): BoardService { return new BoardServiceImpl(options); }
