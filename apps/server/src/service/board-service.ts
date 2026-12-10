import { AgentIdSchema, TerminalIdSchema, type AgentId, type AgentSummary, type FrontGateBlockId, type FrontGateChangedEvent, type Identity, type IsolationStatusOutput, type ListAgentsOutput, type MachineCode, type ProjectGroup, type ProjectSummary, type QuestionId, type QuestionsChangedEvent, type Segment6BoardEvent, type TerminalId } from "@orca-board/contract";
import type { HerdrFactEvent, HerdrSnapshotPayload, HerdrTerminal } from "../adapters/herdr-types.ts";
import { createActivityThrottler, type ActivityThrottler } from "./activity-throttler.ts";
import { recognizeAgentProvider } from "./agent-recognition.ts";
import { applyFactEventToTerminal, buildScopedIds, durableSummaryEquals, filterProjectGroupsForIdentity, isLocalMachineCode, parseHerdrAddress, projectSummaryEquals } from "./board-helpers.ts";
import { MachineRegistry, loadActiveCrashEntries, type MachineRuntimeInfo, type PublishedEntry } from "./board-machine-registry.ts";
import { projectFinishedTerminal, projectLiveTerminal, resolveAuthoritativeAgentIsolationMode } from "./board-reconciler.ts";
import { PlainTerminalRegistry, buildDecoratedOwnerProjects, executeReadTerminalScreen, handlePlainTerminalReconcile, lookupAgentRuntime, lookupTerminalRuntime, type AgentLifecycleEvent, type AgentLifecycleListener, type AgentRuntimeTarget, type BoardService, type BoardServiceOptions, type MarkReadResult, type ReadTerminalScreenResult, type TerminalRuntimeTarget } from "./board-terminal-screen.ts";
import { createStatusClearTracker, type StatusClearTracker } from "./status-clear-tracker.ts";
import { executeWatchTerminalScreen, type WatchTerminalScreenResult } from "./terminal-screen-stream.ts";

export type { AgentLifecycleEvent, AgentLifecycleListener, AgentRuntimeTarget, BoardService, ReadTerminalScreenResult };

const REMOTE_LIST_SAFE_DURATION_MS = 2500;
const DEFAULT_STATUS_CLEAR_GRACE_MS = 1000;

class BoardServiceImpl implements BoardService {
  private readonly options: BoardServiceOptions;
  private readonly now: () => Date;
  private readonly throttler: ActivityThrottler;
  private readonly statusClearTracker: StatusClearTracker;
  private readonly machines: MachineRegistry;
  private readonly plainTerminals = new PlainTerminalRegistry();
  private readonly terminalsByAddress = new Map<string, HerdrTerminal>();
  private readonly addressByAgentId = new Map<AgentId, string>();
  private readonly publishedByAgentId = new Map<AgentId, PublishedEntry>();
  private readonly activitiesByAgentId = new Map<AgentId, string | null>();
  private readonly conversationSeqByAgentId = new Map<AgentId, number>();
  private readonly projectsById = new Map<string, ProjectSummary>();
  private readonly preRestartAgentIds = new Set<AgentId>();
  private readonly lifecycleListeners = new Set<AgentLifecycleListener>();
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

  private emitLifecycle(event: AgentLifecycleEvent): void { for (const l of this.lifecycleListeners) l(event); }
  private enqueueWork(work: () => Promise<void>): Promise<void> { const run = this.workQueue.then(work, work); this.workQueue = run.catch((err: unknown) => { this.options.logger.error("board_work_queue_failed", { error: err }); }); return run; }
  private scheduleWork(work: () => Promise<void>): void { this.enqueueWork(work).catch((err: unknown) => { this.options.logger.error("board_work_queue_unhandled", { error: err }); }); }
  private dropAddressMapping(agentId: AgentId): void { const addr = this.addressByAgentId.get(agentId); if (addr === undefined) return; this.statusClearTracker.cancel(addr); this.addressByAgentId.delete(agentId); this.terminalsByAddress.delete(addr); }
  private recognizeProviderFor(terminal: HerdrTerminal, agentId: AgentId) {
    return recognizeAgentProvider({ terminal, persistedProvider: this.options.store.getAgentRecord(agentId)?.provider ?? null, ...(this.options.extraKnownCommands !== undefined ? { extraCommands: this.options.extraKnownCommands } : {}) });
  }
  private isRecognizedAgentTerminal(terminal: HerdrTerminal): boolean {
    const info = this.machines.resolveForAddress(terminal.address);
    return info !== null && this.recognizeProviderFor(terminal, buildScopedIds(info.machineCode, parseHerdrAddress(terminal.address).rawLocalId).agentId) !== null;
  }

  private removeItemsForMachine(machineCode: MachineCode): void {
    const ids = new Set<AgentId>();
    for (const [id, entry] of this.publishedByAgentId.entries()) if (entry.summary.machineCode === machineCode) ids.add(id);
    for (const id of [...this.addressByAgentId.keys(), ...this.preRestartAgentIds]) if (id.startsWith(`${machineCode}:`)) ids.add(id);
    for (const id of ids) this.removeByAgentId(id, true, true);
    for (const tid of this.plainTerminals.removeForMachine(machineCode, this.options.eventBus, this.now().toISOString())) {
      this.dropAddressMapping(AgentIdSchema.parse(tid));
    }
  }

  private removeByAgentId(agentId: AgentId, deletePersisted: boolean, dropTerminal = false): void {
    this.throttler.cancel(agentId);
    this.activitiesByAgentId.delete(agentId);
    this.conversationSeqByAgentId.delete(agentId);
    this.preRestartAgentIds.delete(agentId);
    if (dropTerminal) this.dropAddressMapping(agentId);
    else { const addr = this.addressByAgentId.get(agentId); if (addr !== undefined) this.statusClearTracker.cancel(addr); }
    const existing = this.publishedByAgentId.get(agentId);
    const persisted = this.options.store.getAgentRecord(agentId);
    if (deletePersisted) this.options.store.deleteAgentRecord(agentId);
    if (existing !== undefined) this.publishedByAgentId.delete(agentId);
    const projectId = existing?.summary.projectId ?? persisted?.lastProjectId ?? null;
    if (projectId !== null && (existing !== undefined || persisted !== null)) {
      this.options.eventBus.publishDurable({ kind: "agent_removed", serverTime: this.now().toISOString(), agentId, projectId });
      this.emitLifecycle({ kind: "removed", agentId });
    }
  }

  private async reconcileTerminal(terminal: HerdrTerminal): Promise<AgentId | null> {
    let machineInfo = this.machines.resolveForAddress(terminal.address);
    if (machineInfo === null) { await this.syncMachinesFromHerdr(); machineInfo = this.machines.resolveForAddress(terminal.address); if (machineInfo === null) return null; }
    const { agentId, terminalId } = buildScopedIds(machineInfo.machineCode, parseHerdrAddress(terminal.address).rawLocalId);
    const prevAddr = this.addressByAgentId.get(agentId);
    if (prevAddr !== undefined && prevAddr !== terminal.address) { this.statusClearTracker.cancel(prevAddr); this.terminalsByAddress.delete(prevAddr); }
    this.terminalsByAddress.set(terminal.address, terminal);
    this.addressByAgentId.set(agentId, terminal.address);
    this.preRestartAgentIds.delete(agentId);
    const parentLabels = this.machines.extractParentLabels(terminal, machineInfo.machineCode);
    const provider = this.recognizeProviderFor(terminal, agentId);
    if (provider === null) {
      this.removeByAgentId(agentId, true, false);
      if (terminal.state === "finished") this.emitLifecycle({ kind: "terminal_finished", agentId });
      await handlePlainTerminalReconcile({ terminal, machineInfo, terminalId, parentLabels, projectResolver: this.options.projectResolver, plainTerminals: this.plainTerminals, projectsById: this.projectsById, eventBus: this.options.eventBus, nowIso: this.now().toISOString(), ...(this.options.homeDir !== undefined ? { homeDir: this.options.homeDir } : {}) });
      return agentId;
    }
    this.plainTerminals.remove(terminalId, this.options.eventBus, this.now().toISOString());
    const nowDate = this.now();
    const shared = { terminal, machineInfo, agentId, terminalId, parentLabels, provider, projectResolver: this.options.projectResolver, store: this.options.store };
    const outcome = terminal.state === "finished" ? await projectFinishedTerminal({ ...shared, nowDate, crashedAgentRetentionHours: this.options.crashedAgentRetentionHours }) : await projectLiveTerminal({ ...shared, prevSummary: this.publishedByAgentId.get(agentId)?.summary, nowIso: nowDate.toISOString() });
    if (outcome.action === "remove") this.removeByAgentId(agentId, outcome.deletePersisted, false);
    else this.publishIfChanged(outcome.summary, outcome.project, outcome.activity);
    if (terminal.state === "finished") this.emitLifecycle({ kind: "terminal_finished", agentId });
    return agentId;
  }

  private publishIfChanged(summary: AgentSummary, project: ProjectSummary, activity: string | null): void {
    this.projectsById.set(project.id, project);
    const prevEntry = this.publishedByAgentId.get(summary.id);
    const prevActivity = this.activitiesByAgentId.get(summary.id) ?? null;
    this.activitiesByAgentId.set(summary.id, activity);
    const convSeq = this.conversationSeqByAgentId.get(summary.id);
    const decorated: AgentSummary = convSeq !== undefined ? { ...summary, conversationSeq: convSeq } : summary;
    this.publishedByAgentId.set(summary.id, { summary: decorated, project });
    const durableChanged = prevEntry === undefined || !durableSummaryEquals(prevEntry.summary, decorated) || !projectSummaryEquals(prevEntry.project, project);
    if (durableChanged) {
      this.throttler.cancel(decorated.id);
      this.options.eventBus.publishDurable({ kind: "agent_upserted", serverTime: this.now().toISOString(), project, agent: decorated }, activity);
      this.emitLifecycle({ kind: "updated", agentId: decorated.id, status: decorated.status, statusSince: decorated.statusSince, turnSeq: decorated.turnSeq });
      return;
    }
    if (prevActivity !== activity) this.throttler.schedule(decorated.id, activity, decorated.status !== "working");
  }

  private canPruneMissingMachine(code: MachineCode, snapshot: HerdrSnapshotPayload, seenMachines: ReadonlySet<MachineCode>): boolean {
    if (isLocalMachineCode(code)) return true;
    const info = this.machines.getByCode(code);
    if (info === undefined || info.state !== "connected") return false;
    return seenMachines.has(code) || (snapshot.source !== "missed" && snapshot.listDurationMs !== undefined && snapshot.listDurationMs < REMOTE_LIST_SAFE_DURATION_MS);
  }

  private resolveMissingMachineCode(agentId: AgentId): MachineCode | undefined {
    const known = this.publishedByAgentId.get(agentId)?.summary.machineCode
      ?? this.plainTerminals.get(TerminalIdSchema.parse(agentId))?.summary.machineCode
      ?? this.options.store.getAgentRecord(agentId)?.machineCode;
    if (known !== undefined) return known;
    const addr = this.addressByAgentId.get(agentId);
    return addr !== undefined ? this.machines.resolveForAddress(addr)?.machineCode : undefined;
  }

  private pruneMissingAfterSnapshot(snapshot: HerdrSnapshotPayload, seenAgentIds: ReadonlySet<AgentId>, seenMachines: ReadonlySet<MachineCode>): void {
    const candidates = new Set<AgentId>([...this.publishedByAgentId.keys(), ...this.preRestartAgentIds, ...this.addressByAgentId.keys(), ...[...this.plainTerminals.keys()].map((t) => AgentIdSchema.parse(t))]);
    const nowIso = this.now().toISOString();
    for (const agentId of candidates) {
      if (seenAgentIds.has(agentId)) continue;
      const code = this.resolveMissingMachineCode(agentId);
      if (code !== undefined && this.canPruneMissingMachine(code, snapshot, seenMachines)) {
        this.removeByAgentId(agentId, true, true);
        this.plainTerminals.remove(TerminalIdSchema.parse(agentId), this.options.eventBus, nowIso);
      }
    }
  }

  private async reconcileSnapshotTerminal(terminal: HerdrTerminal, seenAgentIds: Set<AgentId>, liveAgentIds: Set<AgentId>, seenMachines: Set<MachineCode>): Promise<void> {
    const info = this.machines.resolveForAddress(terminal.address);
    if (info !== null && this.statusClearTracker.shouldDeferSnapshot(terminal, () => this.isRecognizedAgentTerminal(terminal))) {
      this.terminalsByAddress.set(terminal.address, terminal);
      const deferredId = buildScopedIds(info.machineCode, parseHerdrAddress(terminal.address).rawLocalId).agentId;
      seenAgentIds.add(deferredId);
      if (terminal.state === "live") liveAgentIds.add(deferredId);
      seenMachines.add(info.machineCode);
      return;
    }
    const agentId = await this.reconcileTerminal(terminal);
    if (agentId === null) return;
    seenAgentIds.add(agentId);
    if (terminal.state === "live") liveAgentIds.add(agentId);
    const resolved = info ?? this.machines.resolveForAddress(terminal.address);
    if (resolved !== null) seenMachines.add(resolved.machineCode);
  }

  private async applySnapshotInternal(snapshot: HerdrSnapshotPayload): Promise<void> {
    this.machines.setLocalCore(snapshot.localCore);
    if (snapshot.machines.length > 0 || snapshot.source !== "missed") {
      const diff = this.machines.sync(snapshot.machines, this.now().toISOString(), snapshot.source !== "missed");
      this.options.logger.registerRemoteMachines(diff.sanitizerEntries);
      for (const code of diff.removedCodes) this.removeItemsForMachine(code);
    }
    const seenAgentIds = new Set<AgentId>();
    const liveAgentIds = new Set<AgentId>();
    const seenMachines = new Set<MachineCode>();
    for (const terminal of snapshot.terminals) await this.reconcileSnapshotTerminal(terminal, seenAgentIds, liveAgentIds, seenMachines);
    this.pruneMissingAfterSnapshot(snapshot, seenAgentIds, seenMachines);
    const connectedMachines = new Set<MachineCode>(["m1"]);
    for (const m of this.machines.list()) if (this.canPruneMissingMachine(m.machineCode, snapshot, seenMachines)) connectedMachines.add(m.machineCode);
    this.emitLifecycle({ kind: "snapshot_reconciled", liveAgentIds, connectedMachines, isInitial: snapshot.source === "initial" });
    this.preRestartAgentIds.clear();
    this.pruneExpiredCrashesOnce();
  }

  private async applyEventInternal(event: HerdrFactEvent): Promise<void> {
    if (event.terminal === null) return;
    if (event.type === "removed") {
      this.statusClearTracker.cancel(event.terminal);
      const info = this.machines.resolveForAddress(event.terminal);
      if (info !== null) {
        const ids = buildScopedIds(info.machineCode, parseHerdrAddress(event.terminal).rawLocalId);
        this.removeByAgentId(ids.agentId, true, true);
        this.emitLifecycle({ kind: "terminal_finished", agentId: ids.agentId });
        this.plainTerminals.remove(ids.terminalId, this.options.eventBus, this.now().toISOString());
      }
      this.terminalsByAddress.delete(event.terminal);
      return;
    }
    const updated = applyFactEventToTerminal(this.terminalsByAddress.get(event.terminal), event);
    if (updated === null) {
      const info = event.type === "finished" ? this.machines.resolveForAddress(event.terminal) : null;
      if (info !== null) this.emitLifecycle({ kind: "terminal_finished", agentId: buildScopedIds(info.machineCode, parseHerdrAddress(event.terminal).rawLocalId).agentId });
      return;
    }
    if (this.statusClearTracker.tryDeferEvent(event.type, updated, () => this.isRecognizedAgentTerminal(updated))) { this.terminalsByAddress.set(event.terminal, updated); return; }
    await this.reconcileTerminal(updated);
  }

  private async syncMachinesFromHerdr(): Promise<boolean> {
    if (!this.options.herdrClient.isConnected()) return false;
    const diff = this.machines.sync(await this.options.herdrClient.listMachines(), this.now().toISOString(), true);
    this.options.logger.registerRemoteMachines(diff.sanitizerEntries);
    for (const code of diff.removedCodes) this.removeItemsForMachine(code);
    return diff.reconnectedCodes.length > 0 || diff.renamedCodes.length > 0;
  }

  async start(): Promise<void> {
    await this.options.herdrClient.start({
      onSnapshot: (snapshot) => this.enqueueWork(() => this.applySnapshotInternal(snapshot)),
      onEvent: (event) => this.enqueueWork(() => this.applyEventInternal(event)),
    });
    this.machinePollTimer = setInterval(() => { void this.pollMachinesOnce().catch((err: unknown) => { this.options.logger.debug("machine_poll_failed", { error: err }); }); }, this.options.machinePollIntervalMs);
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

  private buildOwnerProjectGroups(): ProjectGroup[] { return buildDecoratedOwnerProjects({ projectsById: this.projectsById, publishedByAgentId: this.publishedByAgentId, activitiesByAgentId: this.activitiesByAgentId, conversationSeqByAgentId: this.conversationSeqByAgentId, plainTerminals: this.plainTerminals }); }
  listAgents(identity: Identity): ListAgentsOutput { return { serverTime: this.now().toISOString(), latestSeq: this.options.eventBus.getLatestSeq(), projects: filterProjectGroupsForIdentity(this.buildOwnerProjectGroups(), identity) }; }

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

  subscribeEvents(afterSeq: number | undefined, signal?: AbortSignal): AsyncGenerator<Segment6BoardEvent, void, void> {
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
    for (const record of this.options.store.listAgentRecords()) if (record.crashExpiresAt !== null && record.crashExpiresAt <= nowIso) this.removeByAgentId(record.agentId, true);
  }
  getAgentRuntime(agentId: AgentId): AgentRuntimeTarget | null { return lookupAgentRuntime({ agentId, publishedByAgentId: this.publishedByAgentId, addressByAgentId: this.addressByAgentId, terminalsByAddress: this.terminalsByAddress, machines: this.machines }); }
  getTerminalRuntime(terminalId: TerminalId): TerminalRuntimeTarget | null { return lookupTerminalRuntime({ terminalId, plainTerminals: this.plainTerminals, publishedByAgentId: this.publishedByAgentId, addressByAgentId: this.addressByAgentId, terminalsByAddress: this.terminalsByAddress, machines: this.machines }); }
  notifyConversationUpdated(agentId: AgentId, conversationSeq: number): void {
    if (!this.publishedByAgentId.has(agentId) || conversationSeq <= 0 || conversationSeq <= (this.conversationSeqByAgentId.get(agentId) ?? 0)) return;
    this.conversationSeqByAgentId.set(agentId, conversationSeq);
    this.options.eventBus.publishConversationUpdated(agentId, conversationSeq);
  }
  notifyQuestionsChanged(changeKind: QuestionsChangedEvent["changeKind"], questionId: QuestionId | null, pendingCount: number): void { this.options.eventBus.publishQuestionsChanged(changeKind, questionId, pendingCount); }
  notifyFrontGateChanged(changeKind: FrontGateChangedEvent["changeKind"], blockId: FrontGateBlockId | null, pendingCount: number): void { this.options.eventBus.publishFrontGateChanged(changeKind, blockId, pendingCount); }
  refreshAgentIsolation(agentId: AgentId): void {
    const entry = this.publishedByAgentId.get(agentId);
    if (entry === undefined) return;
    const nextMode = resolveAuthoritativeAgentIsolationMode(entry.summary.machineCode, this.options.store, agentId);
    if (entry.summary.isolationMode !== nextMode) this.publishIfChanged({ ...entry.summary, isolationMode: nextMode }, entry.project, this.activitiesByAgentId.get(agentId) ?? null);
  }
  notifyIsolationChanged(status: IsolationStatusOutput): void { this.options.eventBus.publishIsolationChanged(status); }
  onAgentLifecycleChange(listener: AgentLifecycleListener): () => void { this.lifecycleListeners.add(listener); return () => { this.lifecycleListeners.delete(listener); }; }
  readTerminalScreen(terminalId: TerminalId, lines?: number): Promise<ReadTerminalScreenResult> { return executeReadTerminalScreen({ target: this.getTerminalRuntime(terminalId), terminalId, lines, herdrClient: this.options.herdrClient, now: this.now }); }
  watchTerminalScreen(terminalId: TerminalId, signal?: AbortSignal): Promise<WatchTerminalScreenResult> { return executeWatchTerminalScreen({ target: this.getTerminalRuntime(terminalId), terminalId, herdrClient: this.options.herdrClient, signal }); }
}

export function createBoardService(options: BoardServiceOptions): BoardService { return new BoardServiceImpl(options); }
