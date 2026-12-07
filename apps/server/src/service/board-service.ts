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
import { groupAndSortAgents } from "./status-calculator.ts";

interface BoardServiceOptions {
  readonly herdrClient: HerdrClientPort;
  readonly projectResolver: ProjectResolverPort;
  readonly store: StoragePort;
  readonly eventBus: BoardEventBus;
  readonly logger: ServerLogger;
  readonly activityThrottleMs: number;
  readonly crashedAgentRetentionHours: number;
  readonly machinePollIntervalMs: number;
  readonly extraKnownCommands?: readonly KnownCommandRule[];
  readonly now?: () => Date;
}

type MarkReadResult =
  | { readonly ok: true; readonly output: MarkAgentReadOutput }
  | { readonly ok: false; readonly code: "AGENT_NOT_FOUND" };

export interface BoardService {
  start(): Promise<void>;
  stop(): Promise<void>;
  listAgents(identity: Identity): ListAgentsOutput;
  markAgentRead(agentId: AgentId, upToTurn?: number): MarkReadResult;
  subscribeEvents(
    afterSeq: number | undefined,
    signal?: AbortSignal,
  ): AsyncGenerator<BoardEvent, void, void>;
  listMachineStates(): readonly MachineRuntimeInfo[];
  pollMachinesOnce(): Promise<void>;
  pruneExpiredCrashesOnce(): void;
}

class BoardServiceImpl implements BoardService {
  private readonly options: BoardServiceOptions;
  private readonly now: () => Date;
  private readonly throttler: ActivityThrottler;
  private readonly machines: MachineRegistry;
  private readonly terminalsByAddress = new Map<string, HerdrTerminal>();
  private readonly addressByAgentId = new Map<AgentId, string>();
  private readonly publishedByAgentId = new Map<AgentId, PublishedEntry>();
  private readonly activitiesByAgentId = new Map<AgentId, string | null>();
  private readonly projectsById = new Map<string, ProjectSummary>();
  private machinePollTimer: NodeJS.Timeout | null = null;
  private crashPruneTimer: NodeJS.Timeout | null = null;

  constructor(options: BoardServiceOptions) {
    this.options = options;
    this.now = options.now ?? (() => new Date());
    this.machines = new MachineRegistry(options.store);
    this.throttler = createActivityThrottler({
      throttleMs: options.activityThrottleMs,
      now: () => this.now().getTime(),
      emit: (agentId, activity) => {
        this.options.eventBus.publishActivity(agentId, activity);
      },
    });
    for (const restored of loadActiveCrashEntries(options.store, this.now().toISOString())) {
      this.projectsById.set(restored.entry.project.id, restored.entry.project);
      this.publishedByAgentId.set(restored.agentId, restored.entry);
    }
  }

  private removeAgentsForMachine(machineCode: MachineCode): void {
    for (const [agentId, entry] of [...this.publishedByAgentId.entries()]) {
      if (entry.summary.machineCode === machineCode) {
        this.removeByAgentId(agentId, true);
      }
    }
    for (const [agentId] of [...this.addressByAgentId.entries()]) {
      if (agentId.startsWith(`${machineCode}:`)) {
        this.removeByAgentId(agentId, true);
      }
    }
  }

  private removeByAgentId(agentId: AgentId, deletePersisted: boolean): void {
    this.throttler.cancel(agentId);
    this.activitiesByAgentId.delete(agentId);
    const addr = this.addressByAgentId.get(agentId);
    if (addr !== undefined) {
      this.addressByAgentId.delete(agentId);
      this.terminalsByAddress.delete(addr);
    }
    if (deletePersisted) {
      this.options.store.deleteAgentRecord(agentId);
    }
    const existing = this.publishedByAgentId.get(agentId);
    if (existing !== undefined) {
      this.publishedByAgentId.delete(agentId);
      this.options.eventBus.publishDurable({
        kind: "agent_removed",
        serverTime: this.now().toISOString(),
        agentId,
        projectId: existing.summary.projectId,
      });
    }
  }

  private async reconcileTerminal(terminal: HerdrTerminal): Promise<void> {
    let machineInfo = this.machines.resolveForAddress(terminal.address);
    if (machineInfo === null) {
      await this.pollMachinesOnce();
      machineInfo = this.machines.resolveForAddress(terminal.address);
      if (machineInfo === null) return;
    }
    const { rawLocalId } = parseHerdrAddress(terminal.address);
    const { agentId, terminalId } = buildScopedIds(machineInfo.machineCode, rawLocalId);
    this.terminalsByAddress.set(terminal.address, terminal);
    this.addressByAgentId.set(agentId, terminal.address);

    const provider = recognizeAgentProvider({
      terminal,
      persistedProvider: this.options.store.getAgentRecord(agentId)?.provider ?? null,
      ...(this.options.extraKnownCommands !== undefined ? { extraCommands: this.options.extraKnownCommands } : {}),
    });
    if (provider === null) {
      this.removeByAgentId(agentId, false);
      return;
    }

    const nowDate = this.now();
    const shared = { terminal, machineInfo, agentId, terminalId, provider, projectResolver: this.options.projectResolver, store: this.options.store };
    const outcome =
      terminal.state === "finished"
        ? await projectFinishedTerminal({ ...shared, nowDate, crashedAgentRetentionHours: this.options.crashedAgentRetentionHours })
        : await projectLiveTerminal({ ...shared, prevSummary: this.publishedByAgentId.get(agentId)?.summary, nowIso: nowDate.toISOString() });
    if (outcome.action === "remove") {
      this.removeByAgentId(agentId, outcome.deletePersisted);
    } else {
      this.publishIfChanged(outcome.summary, outcome.project, outcome.activity);
    }
  }

  private publishIfChanged(
    summary: AgentSummary,
    project: ProjectSummary,
    activity: string | null,
  ): void {
    this.projectsById.set(project.id, project);
    const prevEntry = this.publishedByAgentId.get(summary.id);
    const prevActivity = this.activitiesByAgentId.get(summary.id) ?? null;
    this.activitiesByAgentId.set(summary.id, activity);
    this.publishedByAgentId.set(summary.id, { summary, project });

    const durableChanged =
      prevEntry === undefined ||
      !durableSummaryEquals(prevEntry.summary, summary) ||
      !projectSummaryEquals(prevEntry.project, project);
    if (durableChanged) {
      this.throttler.cancel(summary.id);
      this.options.eventBus.publishDurable(
        { kind: "agent_upserted", serverTime: this.now().toISOString(), project, agent: summary },
        activity,
      );
      return;
    }
    if (prevActivity !== activity) {
      this.throttler.schedule(summary.id, activity, summary.status !== "working");
    }
  }

  private async handleSnapshot(snapshot: HerdrSnapshotPayload): Promise<void> {
    if (snapshot.machines.length > 0 || snapshot.source !== "missed") {
      const removedCodes = this.machines.sync(
        snapshot.machines,
        this.now().toISOString(),
        snapshot.source !== "missed",
      );
      for (const code of removedCodes) this.removeAgentsForMachine(code);
    }
    const seenAddresses = new Set<string>();
    for (const terminal of snapshot.terminals) {
      seenAddresses.add(terminal.address);
      await this.reconcileTerminal(terminal);
    }
    // Only prune missing LOCAL (m1) terminals on snapshot/missed; missing remote
    // terminals may result from herdr-core's 3s remote list timeout (#66).
    for (const [agentId, entry] of [...this.publishedByAgentId.entries()]) {
      if (!isLocalMachineCode(entry.summary.machineCode)) continue;
      const addr = this.addressByAgentId.get(agentId);
      if (addr !== undefined && !seenAddresses.has(addr)) {
        this.removeByAgentId(agentId, true);
      }
    }
    this.pruneExpiredCrashesOnce();
  }

  private async handleEvent(event: HerdrFactEvent): Promise<void> {
    if (event.terminal === null) return;
    if (event.type === "removed") {
      const { rawLocalId } = parseHerdrAddress(event.terminal);
      const machineInfo = this.machines.resolveForAddress(event.terminal);
      if (machineInfo !== null) {
        this.removeByAgentId(buildScopedIds(machineInfo.machineCode, rawLocalId).agentId, true);
      }
      this.terminalsByAddress.delete(event.terminal);
      return;
    }
    const updated = applyFactEventToTerminal(this.terminalsByAddress.get(event.terminal), event);
    if (updated !== null) await this.reconcileTerminal(updated);
  }

  async start(): Promise<void> {
    await this.options.herdrClient.start({
      onSnapshot: (snapshot) => this.handleSnapshot(snapshot),
      onEvent: (event) => this.handleEvent(event),
    });
    this.machinePollTimer = setInterval(() => {
      void this.pollMachinesOnce().catch((err: unknown) => {
        this.options.logger.debug("machine_poll_failed", { error: err });
      });
    }, this.options.machinePollIntervalMs);
    this.crashPruneTimer = setInterval(() => {
      this.pruneExpiredCrashesOnce();
    }, 60_000);
  }

  async stop(): Promise<void> {
    if (this.machinePollTimer !== null) {
      clearInterval(this.machinePollTimer);
      this.machinePollTimer = null;
    }
    if (this.crashPruneTimer !== null) {
      clearInterval(this.crashPruneTimer);
      this.crashPruneTimer = null;
    }
    this.throttler.close();
    this.options.eventBus.closeAllSubscribers();
    await this.options.herdrClient.close();
  }

  private buildOwnerProjectGroups(): ProjectGroup[] {
    const summaries = [...this.publishedByAgentId.values()].map((entry) => ({
      ...entry.summary,
      activity: this.activitiesByAgentId.get(entry.summary.id) ?? null,
    }));
    return groupAndSortAgents(this.projectsById, summaries);
  }

  listAgents(identity: Identity): ListAgentsOutput {
    return {
      serverTime: this.now().toISOString(),
      latestSeq: this.options.eventBus.getLatestSeq(),
      projects: filterProjectGroupsForIdentity(this.buildOwnerProjectGroups(), identity),
    };
  }

  markAgentRead(agentId: AgentId, upToTurn?: number): MarkReadResult {
    const entry = this.publishedByAgentId.get(agentId);
    const record = this.options.store.getAgentRecord(agentId);
    if (entry === undefined || record === null) {
      return { ok: false, code: "AGENT_NOT_FOUND" };
    }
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
    return this.options.eventBus.subscribe(
      afterSeq,
      {
        getSnapshotProjects: () => this.buildOwnerProjectGroups(),
        getLiveActivities: () => new Map(this.activitiesByAgentId),
      },
      signal,
    );
  }

  listMachineStates(): readonly MachineRuntimeInfo[] {
    return this.machines.list();
  }

  async pollMachinesOnce(): Promise<void> {
    if (!this.options.herdrClient.isConnected()) return;
    const removedCodes = this.machines.sync(
      await this.options.herdrClient.listMachines(),
      this.now().toISOString(),
      true,
    );
    for (const code of removedCodes) this.removeAgentsForMachine(code);
  }

  pruneExpiredCrashesOnce(): void {
    const nowIso = this.now().toISOString();
    for (const record of this.options.store.listAgentRecords()) {
      if (record.crashExpiresAt !== null && record.crashExpiresAt <= nowIso) {
        this.removeByAgentId(record.agentId, true);
      }
    }
  }
}

export function createBoardService(options: BoardServiceOptions): BoardService {
  return new BoardServiceImpl(options);
}
