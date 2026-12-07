import {
  shouldApplySegment3BoardEvent,
  type AgentId,
  type AgentSummary,
  type PlainTerminalSummary,
  type ProjectGroup,
  type ProjectId,
  type ProjectSummary,
  type Segment3BoardEvent,
  type SnapshotEvent,
  type TerminalId,
} from "@orca-board/contract";
import type { BoardApiErrorCode } from "./api-client.ts";
import {
  computeServerOffset,
  extractProjectSummary,
  patchGroupAgent,
  summarizeProjectGroups,
} from "./board-store-helpers.ts";
import { ObservableState } from "./observable-store.ts";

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
  readonly totalTerminalCount: number;
}

export interface BoardStore {
  getSnapshot(): BoardStoreSnapshot;
  subscribe(listener: () => void): () => void;
  applyEvent(event: Segment3BoardEvent, localNowMs?: number): BoardEventApplyStatus;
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
  totalTerminalCount: 0,
};

type DurableBoardEvent = Exclude<
  Segment3BoardEvent,
  { readonly kind: "agent_activity" | "conversation_updated" }
>;

class BoardStoreImpl extends ObservableState<BoardStoreSnapshot> implements BoardStore {
  private readonly projectsById = new Map<ProjectId, ProjectSummary>();
  private readonly agentsById = new Map<AgentId, AgentSummary>();
  private readonly terminalsById = new Map<TerminalId, PlainTerminalSummary>();

  constructor() {
    super(EMPTY_SNAPSHOT);
  }

  private replaceFromSnapshot(event: SnapshotEvent): void {
    this.projectsById.clear();
    this.agentsById.clear();
    this.terminalsById.clear();
    for (const group of event.projects) {
      this.projectsById.set(group.id, extractProjectSummary(group));
      for (const agent of group.agents) this.agentsById.set(agent.id, agent);
      for (const term of group.terminals ?? []) this.terminalsById.set(term.id, term);
    }
  }

  private pruneEmptyProject(projectId: ProjectId): void {
    for (const agent of this.agentsById.values()) {
      if (agent.projectId === projectId) return;
    }
    for (const terminal of this.terminalsById.values()) {
      if (terminal.projectId === projectId) return;
    }
    this.projectsById.delete(projectId);
  }

  private applyEphemeralAgentPatch(
    agentId: AgentId,
    serverTime: string,
    localNowMs: number,
    updater: (agent: AgentSummary) => AgentSummary,
  ): BoardEventApplyStatus {
    const existing = this.agentsById.get(agentId);
    if (existing === undefined) return "ignored";
    const nextOffset = computeServerOffset(
      serverTime,
      localNowMs,
      this.snapshot.serverTimeOffsetMs,
    );
    const updated = updater(existing);
    if (updated === existing) {
      if (nextOffset !== this.snapshot.serverTimeOffsetMs) {
        this.setSnapshot({ ...this.snapshot, serverTimeOffsetMs: nextOffset });
      }
      return "applied";
    }
    this.agentsById.set(agentId, updated);
    this.setSnapshot({
      ...this.snapshot,
      projects: patchGroupAgent(
        this.snapshot.projects,
        existing.projectId,
        agentId,
        () => updated,
      ),
      serverTimeOffsetMs: nextOffset,
      errorCode: null,
    });
    return "applied";
  }

  private applyDurablePayload(event: DurableBoardEvent): void {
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
      case "agent_removed":
        this.agentsById.delete(event.agentId);
        this.pruneEmptyProject(event.projectId);
        return;
      case "terminal_upserted": {
        const previous = this.terminalsById.get(event.terminal.id);
        this.projectsById.set(event.project.id, event.project);
        this.terminalsById.set(event.terminal.id, event.terminal);
        if (previous !== undefined && previous.projectId !== event.project.id) {
          this.pruneEmptyProject(previous.projectId);
        }
        return;
      }
      case "terminal_removed":
        this.terminalsById.delete(event.terminalId);
        this.pruneEmptyProject(event.projectId);
        return;
    }
  }

  applyEvent(
    event: Segment3BoardEvent,
    localNowMs: number = Date.now(),
  ): BoardEventApplyStatus {
    const decision = shouldApplySegment3BoardEvent(
      event,
      this.snapshot.lastAppliedDurableSeq,
    );
    if (decision.resync) return "resync_required";
    if (!decision.apply) return "ignored";
    if (event.kind === "agent_activity") {
      return this.applyEphemeralAgentPatch(
        event.agentId,
        event.serverTime,
        localNowMs,
        (a) => (a.activity === event.activity ? a : { ...a, activity: event.activity }),
      );
    }
    if (event.kind === "conversation_updated") {
      return this.applyEphemeralAgentPatch(
        event.agentId,
        event.serverTime,
        localNowMs,
        (a) =>
          a.conversationSeq === event.conversationSeq
            ? a
            : { ...a, conversationSeq: event.conversationSeq },
      );
    }
    this.applyDurablePayload(event);
    const grouped = summarizeProjectGroups(
      this.projectsById,
      this.agentsById,
      this.terminalsById,
    );
    this.setSnapshot({
      ...this.snapshot,
      ...grouped,
      hasSnapshot: this.snapshot.hasSnapshot || event.kind === "snapshot",
      lastAppliedDurableSeq: decision.nextDurableSeq,
      serverTimeOffsetMs: computeServerOffset(
        event.serverTime,
        localNowMs,
        this.snapshot.serverTimeOffsetMs,
      ),
      errorCode: null,
    });
    return "applied";
  }

  resetCursorForResync(): void {
    if (this.snapshot.lastAppliedDurableSeq === null) return;
    this.setSnapshot({ ...this.snapshot, lastAppliedDurableSeq: null });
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
    this.setSnapshot({
      ...this.snapshot,
      connectionState: state,
      disconnectedSinceMs,
      ...(state === "connected" ? { errorCode: null } : {}),
    });
  }

  setError(code: BoardApiErrorCode | null): void {
    if (this.snapshot.errorCode === code) return;
    this.setSnapshot({ ...this.snapshot, errorCode: code });
  }

  clearAll(): void {
    this.projectsById.clear();
    this.agentsById.clear();
    this.terminalsById.clear();
    this.setSnapshot(EMPTY_SNAPSHOT);
  }
}

export function createBoardStore(): BoardStore {
  return new BoardStoreImpl();
}
