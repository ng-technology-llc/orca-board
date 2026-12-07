import {
  decideSseResumeAction,
  type AgentActivityEvent,
  type AgentId,
  type ConversationUpdatedEvent,
  type FrontGateBlockId,
  type FrontGateChangedEvent,
  type IsolationState,
  type IsolationStatusChangedEvent,
  type ProjectGroup,
  type QuestionId,
  type QuestionsChangedEvent,
  type Segment6BoardEvent,
  type SnapshotEvent,
} from "@orca-board/contract";
import type {
  DurableBoardEvent,
  DurableBoardEventDraft,
  StoragePort,
} from "../adapters/sqlite-store.ts";

export interface EventBusOptions {
  readonly store: StoragePort;
  readonly retentionMaxEvents: number;
  readonly retentionMaxHours: number;
  readonly now?: () => Date;
}

interface SnapshotSource {
  readonly getSnapshotProjects: () => readonly ProjectGroup[];
  readonly getLiveActivities: () => ReadonlyMap<AgentId, string | null>;
}

interface SubscriberQueue {
  readonly buffer: Segment6BoardEvent[];
  notify: (() => void) | null;
  closed: boolean;
}

export interface BoardEventBus {
  publishDurable(
    draft: DurableBoardEventDraft,
    liveActivity?: string | null,
  ): DurableBoardEvent;
  publishActivity(agentId: AgentId, activity: string | null): AgentActivityEvent;
  publishConversationUpdated(
    agentId: AgentId,
    conversationSeq: number,
  ): ConversationUpdatedEvent;
  publishQuestionsChanged(
    changeKind: QuestionsChangedEvent["changeKind"],
    questionId: QuestionId | null,
    pendingCount: number,
  ): QuestionsChangedEvent;
  publishFrontGateChanged(
    changeKind: FrontGateChangedEvent["changeKind"],
    blockId: FrontGateBlockId | null,
    pendingCount: number,
  ): FrontGateChangedEvent;
  publishIsolationStatusChanged(
    overallState: IsolationState,
  ): IsolationStatusChangedEvent;
  getLatestSeq(): number;
  subscribe(
    afterSeq: number | undefined,
    source: SnapshotSource,
    signal?: AbortSignal,
  ): AsyncGenerator<Segment6BoardEvent, void, void>;
  closeAllSubscribers(): void;
}

function hydrateLiveActivity(
  persisted: DurableBoardEvent,
  liveActivity: string | null | undefined,
): Segment6BoardEvent {
  if (persisted.kind === "agent_upserted" && liveActivity !== undefined) {
    return {
      ...persisted,
      agent: {
        ...persisted.agent,
        activity: liveActivity,
      },
    };
  }
  return persisted;
}

function shouldEmitQueuedEvent(
  event: Segment6BoardEvent,
  watermarkSeq: number,
): boolean {
  if (event.kind === "snapshot") {
    return true;
  }
  if (
    event.kind === "agent_activity" ||
    event.kind === "conversation_updated" ||
    event.kind === "questions_changed" ||
    event.kind === "front_gate_changed" ||
    event.kind === "isolation_status_changed"
  ) {
    return event.seq >= watermarkSeq;
  }
  return event.seq > watermarkSeq;
}

function isDurableSequenceEvent(event: Segment6BoardEvent): boolean {
  return (
    event.kind === "agent_upserted" ||
    event.kind === "agent_removed" ||
    event.kind === "terminal_upserted" ||
    event.kind === "terminal_removed" ||
    event.kind === "snapshot"
  );
}

function waitForQueueWake(
  queue: SubscriberQueue,
  signal: AbortSignal | undefined,
): Promise<void> {
  if (queue.buffer.length > 0 || queue.closed || signal?.aborted === true) {
    return Promise.resolve();
  }
  return new Promise<void>((resolve) => {
    const onAbort = (): void => {
      queue.notify = null;
      resolve();
    };
    queue.notify = (): void => {
      signal?.removeEventListener("abort", onAbort);
      queue.notify = null;
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

class BoardEventBusImpl implements BoardEventBus {
  private readonly options: EventBusOptions;
  private readonly now: () => Date;
  private readonly subscribers = new Set<SubscriberQueue>();

  constructor(options: EventBusOptions) {
    this.options = options;
    this.now = options.now ?? (() => new Date());
  }

  private pushToAll(event: Segment6BoardEvent): void {
    for (const sub of this.subscribers) {
      if (sub.closed) {
        continue;
      }
      sub.buffer.push(event);
      if (sub.notify !== null) {
        sub.notify();
      }
    }
  }

  private pruneRetentionWindow(): void {
    const cutoffMs =
      this.now().getTime() - this.options.retentionMaxHours * 3600 * 1000;
    this.options.store.pruneBoardEvents({
      maxEvents: this.options.retentionMaxEvents,
      minServerTimeIso: new Date(cutoffMs).toISOString(),
    });
  }

  publishDurable(
    draft: DurableBoardEventDraft,
    liveActivity?: string | null,
  ): DurableBoardEvent {
    const persisted = this.options.store.appendBoardEvent(draft);
    this.pruneRetentionWindow();
    const broadcastEvent = hydrateLiveActivity(persisted, liveActivity);
    this.pushToAll(broadcastEvent);
    return persisted;
  }

  publishActivity(agentId: AgentId, activity: string | null): AgentActivityEvent {
    const latestSeq = this.options.store.getEventRetentionBounds().latestSeq;
    const event: AgentActivityEvent = {
      kind: "agent_activity",
      seq: latestSeq,
      serverTime: this.now().toISOString(),
      agentId,
      activity,
    };
    this.pushToAll(event);
    return event;
  }

  publishConversationUpdated(
    agentId: AgentId,
    conversationSeq: number,
  ): ConversationUpdatedEvent {
    const latestSeq = this.options.store.getEventRetentionBounds().latestSeq;
    const event: ConversationUpdatedEvent = {
      kind: "conversation_updated",
      seq: latestSeq,
      serverTime: this.now().toISOString(),
      agentId,
      conversationSeq,
    };
    this.pushToAll(event);
    return event;
  }

  publishQuestionsChanged(changeKind: QuestionsChangedEvent["changeKind"], questionId: QuestionId | null, pendingCount: number): QuestionsChangedEvent {
    const event: QuestionsChangedEvent = { kind: "questions_changed", seq: this.options.store.getEventRetentionBounds().latestSeq, serverTime: this.now().toISOString(), pendingCount, changeKind, questionId };
    this.pushToAll(event);
    return event;
  }

  publishFrontGateChanged(changeKind: FrontGateChangedEvent["changeKind"], blockId: FrontGateBlockId | null, pendingCount: number): FrontGateChangedEvent {
    const event: FrontGateChangedEvent = { kind: "front_gate_changed", seq: this.options.store.getEventRetentionBounds().latestSeq, serverTime: this.now().toISOString(), pendingCount, changeKind, blockId };
    this.pushToAll(event);
    return event;
  }

  publishIsolationStatusChanged(overallState: IsolationState): IsolationStatusChangedEvent {
    const event: IsolationStatusChangedEvent = { kind: "isolation_status_changed", seq: this.options.store.getEventRetentionBounds().latestSeq, serverTime: this.now().toISOString(), overallState };
    this.pushToAll(event);
    return event;
  }

  getLatestSeq(): number {
    return this.options.store.getEventRetentionBounds().latestSeq;
  }

  private buildInitialFrames(
    afterSeq: number | undefined,
    source: SnapshotSource,
  ): {
    readonly frames: readonly Segment6BoardEvent[];
    readonly watermarkSeq: number;
  } {
    const bounds = this.options.store.getEventRetentionBounds();
    const action = decideSseResumeAction({
      afterSeq,
      oldestRetainedSeq: bounds.oldestRetainedSeq,
      latestSeq: bounds.latestSeq,
    });
    const serverTime = this.now().toISOString();

    if (action === "initial_snapshot" || action === "resync_snapshot") {
      const snapshot: SnapshotEvent = {
        kind: "snapshot",
        seq: bounds.latestSeq,
        serverTime,
        reason: action === "initial_snapshot" ? "initial" : "resync",
        projects: [...source.getSnapshotProjects()],
      };
      return { frames: [snapshot], watermarkSeq: bounds.latestSeq };
    }

    const replayAfter = afterSeq ?? 0;
    const replayed = this.options.store.listBoardEventsAfter(
      replayAfter,
      bounds.latestSeq,
    );
    const frames: Segment6BoardEvent[] = [...replayed];
    const activities = source.getLiveActivities();
    for (const [agentId, activity] of activities.entries()) {
      frames.push({
        kind: "agent_activity",
        seq: bounds.latestSeq,
        serverTime,
        agentId,
        activity,
      });
    }
    return { frames, watermarkSeq: bounds.latestSeq };
  }

  async *subscribe(
    afterSeq: number | undefined,
    source: SnapshotSource,
    signal?: AbortSignal,
  ): AsyncGenerator<Segment6BoardEvent, void, void> {
    const queue: SubscriberQueue = { buffer: [], notify: null, closed: false };
    this.subscribers.add(queue);
    try {
      const initial = this.buildInitialFrames(afterSeq, source);
      let watermarkSeq = initial.watermarkSeq;
      for (const frame of initial.frames) {
        if (signal?.aborted === true) return;
        yield frame;
      }

      while (signal?.aborted !== true && (!queue.closed || queue.buffer.length > 0)) {
        if (queue.buffer.length === 0) {
          await waitForQueueWake(queue, signal);
          continue;
        }
        const next = queue.buffer.shift();
        if (next === undefined || !shouldEmitQueuedEvent(next, watermarkSeq)) {
          continue;
        }
        if (isDurableSequenceEvent(next)) {
          watermarkSeq = next.seq;
        }
        yield next;
      }
    } finally {
      queue.closed = true;
      this.subscribers.delete(queue);
    }
  }

  closeAllSubscribers(): void {
    for (const sub of this.subscribers) {
      sub.closed = true;
      if (sub.notify !== null) {
        sub.notify();
      }
    }
    this.subscribers.clear();
  }
}

export function createBoardEventBus(options: EventBusOptions): BoardEventBus {
  return new BoardEventBusImpl(options);
}
