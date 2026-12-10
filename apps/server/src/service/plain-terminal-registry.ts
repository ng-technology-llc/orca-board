import {
  AgentIdSchema,
  OTHER_PROJECT_SUMMARY,
  groupAndSortProjectItems,
  type AgentId,
  type AgentSummary,
  type MachineCode,
  type PlainTerminalSummary,
  type ProjectGroup,
  type ProjectSummary,
  type TerminalId,
} from "@orca-board/contract";
import type { HerdrTerminal } from "../adapters/herdr-types.ts";
import type { StoragePort } from "../adapters/sqlite-store.ts";
import { plainTerminalSummaryEquals, projectSummaryEquals, type TerminalParentLabels } from "./board-helpers.ts";
import type { PublishedEntry } from "./board-machine-registry.ts";
import { projectLivePlainTerminal, type ReconcileOutcome, type ResolvedMachineTarget } from "./board-reconciler.ts";
import type { BoardEventBus } from "./event-bus.ts";

export interface PublishedPlainTerminal {
  readonly summary: PlainTerminalSummary;
  readonly project: ProjectSummary;
}

function handlePlainTerminalReconcile(params: {
  readonly terminal: HerdrTerminal;
  readonly machineInfo: ResolvedMachineTarget;
  readonly terminalId: TerminalId;
  readonly parentLabels: TerminalParentLabels;
  readonly project: ProjectSummary;
  readonly plainTerminals: PlainTerminalRegistry;
  readonly projectsById: Map<string, ProjectSummary>;
  readonly eventBus: BoardEventBus;
  readonly nowIso: string;
  readonly homeDir?: string;
}): void {
  if (params.terminal.state !== "live") {
    params.plainTerminals.remove(params.terminalId, params.eventBus, params.nowIso);
    return;
  }
  const plain = projectLivePlainTerminal({
    terminal: params.terminal,
    machineInfo: params.machineInfo,
    terminalId: params.terminalId,
    parentLabels: params.parentLabels,
    project: params.project,
    ...(params.homeDir !== undefined ? { homeDir: params.homeDir } : {}),
  });
  params.projectsById.set(plain.project.id, plain.project);
  params.plainTerminals.publishIfChanged(
    plain.summary,
    plain.project,
    params.eventBus,
    params.nowIso,
  );
}

export function buildDecoratedOwnerProjects(params: {
  readonly projectsById: ReadonlyMap<string, ProjectSummary>;
  readonly publishedByAgentId: ReadonlyMap<AgentId, PublishedEntry>;
  readonly activitiesByAgentId: ReadonlyMap<AgentId, string | null>;
  readonly conversationSeqByAgentId: ReadonlyMap<AgentId, number>;
  readonly plainTerminals: PlainTerminalRegistry;
}): ProjectGroup[] {
  const summaries = [...params.publishedByAgentId.values()].map((e) => {
    const convSeq = params.conversationSeqByAgentId.get(e.summary.id);
    return {
      ...e.summary,
      activity: params.activitiesByAgentId.get(e.summary.id) ?? null,
      ...(convSeq !== undefined ? { conversationSeq: convSeq } : {}),
    };
  });
  const plain = [...params.plainTerminals.values()].map((e) => e.summary);
  return groupAndSortProjectItems(params.projectsById, summaries, plain);
}

export function resolveEffectiveProject(params: {
  readonly terminalId: TerminalId;
  readonly ownProjects: ReadonlyMap<TerminalId, ProjectSummary>;
  readonly parentTerminalIds: ReadonlyMap<TerminalId, TerminalId | null>;
}): ProjectSummary {
  const visited = new Set<TerminalId>();
  let current: TerminalId | null = params.terminalId;
  while (current !== null) {
    if (visited.has(current)) return OTHER_PROJECT_SUMMARY;
    visited.add(current);
    const own = params.ownProjects.get(current);
    if (own === undefined) return OTHER_PROJECT_SUMMARY;
    if (own.kind !== "other") return own;
    current = params.parentTerminalIds.get(current) ?? null;
  }
  return OTHER_PROJECT_SUMMARY;
}

export function reconcileOtherProjectTerminals(params: {
  readonly excludeTerminalId?: TerminalId;
  readonly ownProjects: ReadonlyMap<TerminalId, ProjectSummary>;
  readonly parentTerminalIds: ReadonlyMap<TerminalId, TerminalId | null>;
  readonly publishedByAgentId: ReadonlyMap<AgentId, PublishedEntry>;
  readonly activitiesByAgentId: ReadonlyMap<AgentId, string | null>;
  readonly plainTerminals: PlainTerminalRegistry;
  readonly projectsById: Map<string, ProjectSummary>;
  readonly store: StoragePort;
  readonly eventBus: BoardEventBus;
  readonly nowIso: string;
  readonly publishAgent: (summary: AgentSummary, project: ProjectSummary, activity: string | null) => void;
}): void {
  for (const [terminalId, ownProject] of params.ownProjects.entries()) {
    if (terminalId === params.excludeTerminalId || ownProject.kind !== "other") continue;
    const nextProject = resolveEffectiveProject({ terminalId, ownProjects: params.ownProjects, parentTerminalIds: params.parentTerminalIds });
    const agentId = AgentIdSchema.parse(terminalId);
    const agentEntry = params.publishedByAgentId.get(agentId);
    if (agentEntry !== undefined) {
      if (projectSummaryEquals(agentEntry.project, nextProject)) continue;
      params.store.upsertAgentRecord({
        agentId, terminalId, machineCode: agentEntry.summary.machineCode, provider: agentEntry.summary.provider,
        lastProjectId: nextProject.id, lastProjectKind: nextProject.kind, lastProjectName: nextProject.name, updatedAt: params.nowIso,
      });
      params.publishAgent({ ...agentEntry.summary, projectId: nextProject.id }, nextProject, params.activitiesByAgentId.get(agentId) ?? null);
      continue;
    }
    const plainEntry = params.plainTerminals.get(terminalId);
    if (plainEntry !== undefined && !projectSummaryEquals(plainEntry.project, nextProject)) {
      params.projectsById.set(nextProject.id, nextProject);
      params.plainTerminals.publishIfChanged({ ...plainEntry.summary, projectId: nextProject.id }, nextProject, params.eventBus, params.nowIso);
    }
  }
}

export interface PreparedTerminal {
  readonly terminal: HerdrTerminal;
  readonly machineInfo: ResolvedMachineTarget;
  readonly agentId: AgentId;
  readonly terminalId: TerminalId;
  readonly parentLabels: TerminalParentLabels;
  readonly provider: AgentSummary["provider"] | null;
}

export type PrepareTerminalResult =
  | { readonly status: "unknown_machine" }
  | { readonly status: "removed"; readonly agentId: AgentId }
  | { readonly status: "active"; readonly prepared: PreparedTerminal };

export class ProjectLineageTracker {
  readonly ownProjects = new Map<TerminalId, ProjectSummary>();
  readonly parentIds = new Map<TerminalId, TerminalId | null>();

  set(terminalId: TerminalId, ownProject: ProjectSummary, parentId: TerminalId | null): void {
    this.ownProjects.set(terminalId, ownProject);
    this.parentIds.set(terminalId, parentId);
  }

  delete(terminalId: TerminalId): void {
    this.ownProjects.delete(terminalId);
    this.parentIds.delete(terminalId);
  }

  deleteForMachine(machineCode: MachineCode): void {
    for (const tid of [...this.ownProjects.keys()]) {
      if (tid.startsWith(`${machineCode}:`)) this.delete(tid);
    }
  }

  resolve(terminalId: TerminalId): ProjectSummary {
    return resolveEffectiveProject({ terminalId, ownProjects: this.ownProjects, parentTerminalIds: this.parentIds });
  }
}

export function applyPreparedTerminalToBoard(params: {
  readonly prepared: PreparedTerminal;
  readonly lineage: ProjectLineageTracker;
  readonly plainTerminals: PlainTerminalRegistry;
  readonly publishedByAgentId: ReadonlyMap<AgentId, PublishedEntry>;
  readonly projectsById: Map<string, ProjectSummary>;
  readonly store: StoragePort;
  readonly eventBus: BoardEventBus;
  readonly nowDate: Date;
  readonly crashedAgentRetentionHours: number;
  readonly homeDir?: string;
  readonly projectAgent: (input: {
    readonly terminal: HerdrTerminal;
    readonly machineInfo: ResolvedMachineTarget;
    readonly agentId: AgentId;
    readonly terminalId: TerminalId;
    readonly parentLabels: TerminalParentLabels;
    readonly provider: AgentSummary["provider"];
    readonly prevSummary: AgentSummary | undefined;
    readonly nowDate: Date;
    readonly crashedAgentRetentionHours: number;
    readonly project: ProjectSummary;
    readonly store: StoragePort;
  }) => ReconcileOutcome;
  readonly removeAgent: (agentId: AgentId, deletePersisted: boolean) => void;
  readonly publishAgent: (summary: AgentSummary, project: ProjectSummary, activity: string | null) => void;
  readonly emitFinished: (agentId: AgentId) => void;
}): void {
  const { prepared } = params;
  const project = params.lineage.resolve(prepared.terminalId);
  const nowIso = params.nowDate.toISOString();
  if (prepared.provider === null) {
    params.removeAgent(prepared.agentId, true);
    handlePlainTerminalReconcile({
      terminal: prepared.terminal, machineInfo: prepared.machineInfo, terminalId: prepared.terminalId,
      parentLabels: prepared.parentLabels, project, plainTerminals: params.plainTerminals,
      projectsById: params.projectsById, eventBus: params.eventBus, nowIso,
      ...(params.homeDir !== undefined ? { homeDir: params.homeDir } : {}),
    });
    return;
  }
  params.plainTerminals.remove(prepared.terminalId, params.eventBus, nowIso);
  const outcome = params.projectAgent({
    terminal: prepared.terminal, machineInfo: prepared.machineInfo, agentId: prepared.agentId,
    terminalId: prepared.terminalId, parentLabels: prepared.parentLabels, provider: prepared.provider,
    prevSummary: params.publishedByAgentId.get(prepared.agentId)?.summary, nowDate: params.nowDate,
    crashedAgentRetentionHours: params.crashedAgentRetentionHours, project, store: params.store,
  });
  if (outcome.action === "remove") {
    params.lineage.delete(prepared.terminalId);
    params.removeAgent(prepared.agentId, outcome.deletePersisted);
  } else {
    params.publishAgent(outcome.summary, outcome.project, outcome.activity);
  }
  if (prepared.terminal.state === "finished") params.emitFinished(prepared.agentId);
}

export class PlainTerminalRegistry {
  private readonly items = new Map<TerminalId, PublishedPlainTerminal>();

  get(terminalId: TerminalId): PublishedPlainTerminal | undefined {
    return this.items.get(terminalId);
  }

  keys(): IterableIterator<TerminalId> {
    return this.items.keys();
  }

  values(): IterableIterator<PublishedPlainTerminal> {
    return this.items.values();
  }

  publishIfChanged(
    summary: PlainTerminalSummary,
    project: ProjectSummary,
    eventBus: BoardEventBus,
    nowIso: string,
  ): void {
    const prev = this.items.get(summary.id);
    this.items.set(summary.id, { summary, project });
    if (
      prev === undefined ||
      !plainTerminalSummaryEquals(prev.summary, summary) ||
      !projectSummaryEquals(prev.project, project)
    ) {
      eventBus.publishDurable({
        kind: "terminal_upserted",
        serverTime: nowIso,
        project,
        terminal: summary,
      });
    }
  }

  remove(
    terminalId: TerminalId,
    eventBus: BoardEventBus,
    nowIso: string,
  ): boolean {
    const existing = this.items.get(terminalId);
    if (existing === undefined) return false;
    this.items.delete(terminalId);
    eventBus.publishDurable({
      kind: "terminal_removed",
      serverTime: nowIso,
      terminalId,
      projectId: existing.summary.projectId,
    });
    return true;
  }

  removeForMachine(
    machineCode: MachineCode,
    eventBus: BoardEventBus,
    nowIso: string,
  ): readonly TerminalId[] {
    const removed: TerminalId[] = [];
    for (const [tid, entry] of [...this.items.entries()]) {
      if (entry.summary.machineCode === machineCode) {
        this.remove(tid, eventBus, nowIso);
        removed.push(tid);
      }
    }
    return removed;
  }
}
