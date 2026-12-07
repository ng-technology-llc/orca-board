import {
  decideSseResumeAction,
  type AgentActivityEvent,
  type AgentId,
  type BoardEvent,
  type ProjectGroup,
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
  readonly buffer: BoardEvent[];
  notify: (() => void) | null;
  closed: boolean;
}

export interface BoardEventBus {
  publishDurable(
    draft: DurableBoardEventDraft,
    liveActivity?: string | null,
  ): DurableBoardEvent;
  publishActivity(agentId: AgentId, activity: string | null): AgentActivityEvent;
  getLatestSeq(): number;
  subscribe(
    afterSeq: number | undefined,
    source: SnapshotSource,
    signal?: AbortSignal,
  ): AsyncGenerator<BoardEvent, void, void>;
  closeAllSubscribers(): void;
}

function hydrateLiveActivity(
  persisted: DurableBoardEvent,
  liveActivity: string | null | undefined,
): BoardEvent {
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
  event: BoardEvent,
  watermarkSeq: number,
): boolean {
  if (event.kind === "snapshot") {
    return true;
  }
  if (event.kind === "agent_activity") {
    return event.seq >= watermarkSeq;
  }
  return event.seq > watermarkSeq;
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

  private pushToAll(event: BoardEvent): void {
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

  getLatestSeq(): number {
    return this.options.store.getEventRetentionBounds().latestSeq;
  }

  private buildInitialFrames(
    afterSeq: number | undefined,
    source: SnapshotSource,
  ): { readonly frames: readonly BoardEvent[]; readonly watermarkSeq: number } {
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
    const frames: BoardEvent[] = [...replayed];
    const activities = source.getLiveActivities();
    for (const [agentId, activity] of activities.entries()) {
      if (activity !== null) {
        frames.push({
          kind: "agent_activity",
          seq: bounds.latestSeq,
          serverTime,
          agentId,
          activity,
        });
      }
    }
    return { frames, watermarkSeq: bounds.latestSeq };
  }

  async *subscribe(
    afterSeq: number | undefined,
    source: SnapshotSource,
    signal?: AbortSignal,
  ): AsyncGenerator<BoardEvent, void, void> {
    // Attach live queue BEFORE reading SQLite bounds/replay so no event slips through.
    const queue: SubscriberQueue = { buffer: [], notify: null, closed: false };
    this.subscribers.add(queue);
    try {
      const initial = this.buildInitialFrames(afterSeq, source);
      let watermarkSeq = initial.watermarkSeq;
      for (const frame of initial.frames) {
        if (signal?.aborted === true) {
          return;
        }
        yield frame;
      }

      while (!queue.closed && signal?.aborted !== true) {
        if (queue.buffer.length === 0) {
          await waitForQueueWake(queue, signal);
          continue;
        }
        const next = queue.buffer.shift();
        if (next === undefined) {
          continue;
        }
        if (!shouldEmitQueuedEvent(next, watermarkSeq)) {
          continue;
        }
        if (next.kind === "agent_upserted" || next.kind === "agent_removed" || next.kind === "snapshot") {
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
