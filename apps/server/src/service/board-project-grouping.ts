import {
  AgentIdSchema,
  OTHER_PROJECT_SUMMARY,
  type AgentId,
  type AgentSummary,
  type MachineCode,
  type ProjectSummary,
  type TerminalId,
} from "@orca-board/contract";
import type { StoragePort } from "../adapters/sqlite-store.ts";
import { projectSummaryEquals } from "./board-helpers.ts";
import type { PublishedEntry } from "./board-machine-registry.ts";
import type { BoardEventBus } from "./event-bus.ts";
import type { PlainTerminalRegistry } from "./plain-terminal-registry.ts";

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
    return resolveEffectiveProject({
      terminalId,
      ownProjects: this.ownProjects,
      parentTerminalIds: this.parentIds,
    });
  }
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
  readonly publishAgent: (
    summary: AgentSummary,
    project: ProjectSummary,
    activity: string | null,
  ) => void;
}): void {
  for (const [terminalId, ownProject] of params.ownProjects.entries()) {
    if (terminalId === params.excludeTerminalId || ownProject.kind !== "other") continue;
    const nextProject = resolveEffectiveProject({
      terminalId,
      ownProjects: params.ownProjects,
      parentTerminalIds: params.parentTerminalIds,
    });
    const agentId = AgentIdSchema.parse(terminalId);
    const agentEntry = params.publishedByAgentId.get(agentId);
    if (agentEntry !== undefined) {
      if (projectSummaryEquals(agentEntry.project, nextProject)) continue;
      params.store.upsertAgentRecord({
        agentId,
        terminalId,
        machineCode: agentEntry.summary.machineCode,
        provider: agentEntry.summary.provider,
        lastProjectId: nextProject.id,
        lastProjectKind: nextProject.kind,
        lastProjectName: nextProject.name,
        updatedAt: params.nowIso,
      });
      params.publishAgent(
        { ...agentEntry.summary, projectId: nextProject.id },
        nextProject,
        params.activitiesByAgentId.get(agentId) ?? null,
      );
      continue;
    }
    const plainEntry = params.plainTerminals.get(terminalId);
    if (plainEntry !== undefined && !projectSummaryEquals(plainEntry.project, nextProject)) {
      params.projectsById.set(nextProject.id, nextProject);
      params.plainTerminals.publishIfChanged(
        { ...plainEntry.summary, projectId: nextProject.id },
        nextProject,
        params.eventBus,
        params.nowIso,
      );
    }
  }
}
