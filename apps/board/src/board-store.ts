import {
  groupAndSortProjectAgents,
  shouldApplyBoardEvent,
  type AgentId,
  type AgentSummary,
  type BoardEvent,
  type ProjectGroup,
  type ProjectId,
  type ProjectSummary,
  type SnapshotEvent,
} from "@orca-board/contract";
import type { BoardApiErrorCode } from "./api-client.ts";

export type BoardConnectionState =
  | "idle"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "offline";

export type BoardEventApplyStatus = "applied" | "ignored" | "resync_required";

export interface BoardStoreSnapshot {
  readonly projects: readonly ProjectGroup[];
  readonly hasSnapshot: boolean;
  readonly lastAppliedDurableSeq: number | null;
  readonly serverTimeOffsetMs: number;
  readonly connectionState: BoardConnectionState;
  readonly disconnectedSinceMs: number | null;
  readonly errorCode: BoardApiErrorCode | null;
  readonly totalAgentCount: number;
  readonly waitingAgentCount: number;
}

export interface BoardStore {
  getSnapshot(): BoardStoreSnapshot;
  subscribe(listener: () => void): () => void;
  applyEvent(event: BoardEvent, localNowMs?: number): BoardEventApplyStatus;
  resetCursorForResync(): void;
  setConnectionState(state: BoardConnectionState, localNowMs?: number): void;
  setError(code: BoardApiErrorCode | null): void;
  clearAll(): void;
}

const EMPTY_SNAPSHOT: BoardStoreSnapshot = {
  projects: [],
  hasSnapshot: false,
  lastAppliedDurableSeq: null,
  serverTimeOffsetMs: 0,
  connectionState: "idle",
  disconnectedSinceMs: null,
  errorCode: null,
  totalAgentCount: 0,
  waitingAgentCount: 0,
};

function extractProjectSummary(group: ProjectGroup): ProjectSummary {
  if (group.kind === "remote_repo") {
    return {
      kind: "remote_repo",
      id: group.id,
      machineCode: null,
      name: group.name,
    };
  }
  return {
    kind: "local",
    id: group.id,
    machineCode: group.machineCode,
    name: group.name,
  };
}

function summarizeGroups(
  projectsById: ReadonlyMap<ProjectId, ProjectSummary>,
  agentsById: ReadonlyMap<AgentId, AgentSummary>,
): {
  readonly projects: readonly ProjectGroup[];
  readonly totalAgentCount: number;
  readonly waitingAgentCount: number;
} {
  let waitingAgentCount = 0;
  for (const agent of agentsById.values()) {
    if (agent.status === "waiting") {
      waitingAgentCount += 1;
    }
  }
  return {
    projects: groupAndSortProjectAgents(projectsById, agentsById.values()),
    totalAgentCount: agentsById.size,
    waitingAgentCount,
  };
}

function patchGroupAgentActivity(
  groups: readonly ProjectGroup[],
  projectId: ProjectId,
  agentId: AgentId,
  activity: string | null,
): readonly ProjectGroup[] {
  const groupIdx = groups.findIndex((g) => g.id === projectId);
  if (groupIdx === -1) return groups;
  const targetGroup = groups[groupIdx];
  if (targetGroup === undefined) return groups;
  const agentIdx = targetGroup.agents.findIndex((a) => a.id === agentId);
  if (agentIdx === -1) return groups;
  const targetAgent = targetGroup.agents[agentIdx];
  if (targetAgent === undefined || targetAgent.activity === activity) {
    return groups;
  }
  const nextAgents = [...targetGroup.agents];
  nextAgents[agentIdx] = { ...targetAgent, activity };
  const nextGroups = [...groups];
  nextGroups[groupIdx] = { ...targetGroup, agents: nextAgents };
  return nextGroups;
}

function computeServerOffset(
  serverTimeIso: string,
  localNowMs: number,
  fallbackOffsetMs: number,
): number {
  const serverMs = Date.parse(serverTimeIso);
  return Number.isFinite(serverMs) ? serverMs - localNowMs : fallbackOffsetMs;
}

class BoardStoreImpl implements BoardStore {
  private readonly listeners = new Set<() => void>();
  private readonly projectsById = new Map<ProjectId, ProjectSummary>();
  private readonly agentsById = new Map<AgentId, AgentSummary>();
  private snapshot: BoardStoreSnapshot = EMPTY_SNAPSHOT;

  getSnapshot(): BoardStoreSnapshot {
    return this.snapshot;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  private replaceFromSnapshot(event: SnapshotEvent): void {
    this.projectsById.clear();
    this.agentsById.clear();
    for (const group of event.projects) {
      this.projectsById.set(group.id, extractProjectSummary(group));
      for (const agent of group.agents) {
        this.agentsById.set(agent.id, agent);
      }
    }
  }

  private pruneEmptyProject(projectId: ProjectId): void {
    for (const agent of this.agentsById.values()) {
      if (agent.projectId === projectId) {
        return;
      }
    }
    this.projectsById.delete(projectId);
  }

  private applyActivityEvent(
    agentId: AgentId,
    activity: string | null,
    serverTime: string,
    localNowMs: number,
  ): BoardEventApplyStatus {
    const existing = this.agentsById.get(agentId);
    if (existing === undefined) {
      return "ignored";
    }
    const nextOffset = computeServerOffset(
      serverTime,
      localNowMs,
      this.snapshot.serverTimeOffsetMs,
    );
    if (existing.activity === activity) {
      if (nextOffset !== this.snapshot.serverTimeOffsetMs) {
        this.snapshot = { ...this.snapshot, serverTimeOffsetMs: nextOffset };
        this.emit();
      }
      return "applied";
    }
    this.agentsById.set(agentId, { ...existing, activity });
    this.snapshot = {
      ...this.snapshot,
      projects: patchGroupAgentActivity(
        this.snapshot.projects,
        existing.projectId,
        agentId,
        activity,
      ),
      serverTimeOffsetMs: nextOffset,
      errorCode: null,
    };
    this.emit();
    return "applied";
  }

  private applyDurablePayload(event: Exclude<BoardEvent, { readonly kind: "agent_activity" }>): void {
    switch (event.kind) {
      case "snapshot":
        this.replaceFromSnapshot(event);
        return;
      case "agent_upserted": {
        const previous = this.agentsById.get(event.agent.id);
        this.projectsById.set(event.project.id, event.project);
        this.agentsById.set(event.agent.id, event.agent);
        if (previous !== undefined && previous.projectId !== event.project.id) {
          this.pruneEmptyProject(previous.projectId);
        }
        return;
      }
      case "agent_removed": {
        this.agentsById.delete(event.agentId);
        this.pruneEmptyProject(event.projectId);
        return;
      }
    }
  }

  applyEvent(
    event: BoardEvent,
    localNowMs: number = Date.now(),
  ): BoardEventApplyStatus {
    const decision = shouldApplyBoardEvent(event, this.snapshot.lastAppliedDurableSeq);
    if (decision.resync) return "resync_required";
    if (!decision.apply) return "ignored";
    if (event.kind === "agent_activity") {
      return this.applyActivityEvent(event.agentId, event.activity, event.serverTime, localNowMs);
    }
    this.applyDurablePayload(event);
    const grouped = summarizeGroups(this.projectsById, this.agentsById);
    this.snapshot = {
      ...this.snapshot,
      projects: grouped.projects,
      totalAgentCount: grouped.totalAgentCount,
      waitingAgentCount: grouped.waitingAgentCount,
      hasSnapshot: this.snapshot.hasSnapshot || event.kind === "snapshot",
      lastAppliedDurableSeq: decision.nextDurableSeq,
      serverTimeOffsetMs: computeServerOffset(event.serverTime, localNowMs, this.snapshot.serverTimeOffsetMs),
      errorCode: null,
    };
    this.emit();
    return "applied";
  }

  resetCursorForResync(): void {
    if (this.snapshot.lastAppliedDurableSeq === null) return;
    this.snapshot = { ...this.snapshot, lastAppliedDurableSeq: null };
    this.emit();
  }

  setConnectionState(
    state: BoardConnectionState,
    localNowMs: number = Date.now(),
  ): void {
    const disconnectedSinceMs =
      state === "connected" || state === "idle"
        ? null
        : (this.snapshot.disconnectedSinceMs ?? localNowMs);
    if (
      this.snapshot.connectionState === state &&
      this.snapshot.disconnectedSinceMs === disconnectedSinceMs &&
      !(state === "connected" && this.snapshot.errorCode !== null)
    ) {
      return;
    }
    this.snapshot = {
      ...this.snapshot,
      connectionState: state,
      disconnectedSinceMs,
      ...(state === "connected" ? { errorCode: null } : {}),
    };
    this.emit();
  }

  setError(code: BoardApiErrorCode | null): void {
    if (this.snapshot.errorCode === code) {
      return;
    }
    this.snapshot = { ...this.snapshot, errorCode: code };
    this.emit();
  }

  clearAll(): void {
    this.projectsById.clear();
    this.agentsById.clear();
    this.snapshot = EMPTY_SNAPSHOT;
    this.emit();
  }
}

export function createBoardStore(): BoardStore {
  return new BoardStoreImpl();
}
