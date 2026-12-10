import {
  groupAndSortProjectItems,
  type AgentId,
  type MachineCode,
  type PlainTerminalSummary,
  type ProjectGroup,
  type ProjectSummary,
  type TerminalId,
} from "@orca-board/contract";
import type { HerdrTerminal } from "../adapters/herdr-types.ts";
import type { ProjectResolverPort } from "../adapters/project-resolver.ts";
import { plainTerminalSummaryEquals, projectSummaryEquals, type TerminalParentLabels } from "./board-helpers.ts";
import type { PublishedEntry } from "./board-machine-registry.ts";
import { projectLivePlainTerminal, type ResolvedMachineTarget } from "./board-reconciler.ts";
import type { BoardEventBus } from "./event-bus.ts";

export interface PublishedPlainTerminal {
  readonly summary: PlainTerminalSummary;
  readonly project: ProjectSummary;
}

export async function handlePlainTerminalReconcile(params: {
  readonly terminal: HerdrTerminal;
  readonly machineInfo: ResolvedMachineTarget;
  readonly terminalId: TerminalId;
  readonly parentLabels: TerminalParentLabels;
  readonly projectResolver: ProjectResolverPort;
  readonly plainTerminals: PlainTerminalRegistry;
  readonly projectsById: Map<string, ProjectSummary>;
  readonly eventBus: BoardEventBus;
  readonly nowIso: string;
  readonly homeDir?: string;
}): Promise<void> {
  if (params.terminal.state !== "live") {
    params.plainTerminals.remove(params.terminalId, params.eventBus, params.nowIso);
    return;
  }
  const plain = await projectLivePlainTerminal({
    terminal: params.terminal,
    machineInfo: params.machineInfo,
    terminalId: params.terminalId,
    parentLabels: params.parentLabels,
    projectResolver: params.projectResolver,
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
