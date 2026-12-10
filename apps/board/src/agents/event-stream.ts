import {
  Segment6BoardEventSchema,
  type Segment6BoardEvent,
  type SubscribeEventsInput,
} from "@orca-board/contract";
import {
  classifyApiError,
  type BoardApiErrorCode,
  type BoardContractClient,
} from "../shared/api-client.ts";
import type { BoardStore } from "./board-store.ts";

export interface EventStreamAdapter {
  subscribeEvents(
    input: SubscribeEventsInput,
    options: { readonly signal: AbortSignal; readonly lastEventId?: string },
  ): Promise<AsyncIterable<Segment6BoardEvent>>;
}

export interface BoardEventStreamOptions {
  readonly adapter: EventStreamAdapter;
  readonly store: BoardStore;
  readonly onUnauthorized: () => void;
  readonly onVersionMismatch: () => void;
  readonly now?: () => number;
  readonly initialBackoffMs?: number;
  readonly maxBackoffMs?: number;
  readonly waitForReconnect?: (
    delayMs: number,
    signal: AbortSignal,
  ) => Promise<void>;
}

const DEFAULT_INITIAL_BACKOFF_MS = 500;
const DEFAULT_MAX_BACKOFF_MS = 10_000;

type StreamAttemptOutcome =
  | { readonly action: "stop"; readonly reason: "aborted" | BoardApiErrorCode }
  | {
      readonly action: "retry";
      readonly resetBackoff: boolean;
      readonly immediate: boolean;
      readonly errorCode: BoardApiErrorCode | null;
    };

export function createOrpcEventStreamAdapter(
  client: BoardContractClient,
): EventStreamAdapter {
  return {
    subscribeEvents(input, options) {
      return client.events.subscribe(input, {
        signal: options.signal,
        context:
          options.lastEventId !== undefined
            ? { lastEventId: options.lastEventId }
            : {},
      });
    },
  };
}

function waitForReconnectDelay(
  delayMs: number,
  signal: AbortSignal,
): Promise<void> {
  if (signal.aborted) {
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    const onAbort = (): void => {
      globalThis.clearTimeout(timer);
      resolve();
    };
    const timer = globalThis.setTimeout(() => {
      signal.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    signal.addEventListener("abort", onAbort, { once: true });
  });
}

function computeReconnectBackoffMs(
  attempt: number,
  initialMs: number,
  maxMs: number,
): number {
  const scaled = initialMs * 2 ** Math.min(attempt, 6);
  return Math.min(scaled, maxMs);
}

function isSignalAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

interface ConsumeStreamResult {
  readonly connected: boolean;
  readonly resyncRequested: boolean;
}

async function consumeStreamOnce(
  adapter: EventStreamAdapter,
  store: BoardStore,
  outerSignal: AbortSignal,
  now: () => number,
): Promise<ConsumeStreamResult> {
  const attemptController = new AbortController();
  const forwardAbort = (): void => {
    attemptController.abort();
  };
  outerSignal.addEventListener("abort", forwardAbort, { once: true });
  try {
    const afterSeq = store.getSnapshot().lastAppliedDurableSeq;
    const input: SubscribeEventsInput = afterSeq !== null ? { afterSeq } : {};
    const stream = await adapter.subscribeEvents(input, {
      signal: attemptController.signal,
      ...(afterSeq !== null ? { lastEventId: String(afterSeq) } : {}),
    });
    if (isSignalAborted(outerSignal)) {
      return { connected: false, resyncRequested: false };
    }
    store.setConnectionState("connected", now());
    for await (const rawEvent of stream) {
      if (isSignalAborted(outerSignal)) {
        return { connected: true, resyncRequested: false };
      }
      const parsed = Segment6BoardEventSchema.parse(rawEvent);
      const status = store.applyEvent(parsed, now());
      if (status === "resync_required") {
        store.resetCursorForResync();
        attemptController.abort();
        return { connected: true, resyncRequested: true };
      }
    }
    return { connected: true, resyncRequested: false };
  } finally {
    outerSignal.removeEventListener("abort", forwardAbort);
  }
}

async function runSingleAttempt(
  options: BoardEventStreamOptions,
  signal: AbortSignal,
  now: () => number,
): Promise<StreamAttemptOutcome> {
  try {
    const result = await consumeStreamOnce(
      options.adapter,
      options.store,
      signal,
      now,
    );
    if (isSignalAborted(signal)) {
      return { action: "stop", reason: "aborted" };
    }
    return {
      action: "retry",
      resetBackoff: result.connected && !result.resyncRequested,
      immediate: result.resyncRequested,
      errorCode: null,
    };
  } catch (err: unknown) {
    if (isSignalAborted(signal)) {
      return { action: "stop", reason: "aborted" };
    }
    const code = classifyApiError(err);
    if (code === "UNAUTHORIZED") {
      options.store.clearAll();
      options.onUnauthorized();
      return { action: "stop", reason: code };
    }
    if (code === "CONTRACT_VERSION_MISMATCH") {
      options.store.setError(code);
      options.onVersionMismatch();
      return { action: "stop", reason: code };
    }
    options.store.setError(code);
    return {
      action: "retry",
      resetBackoff: false,
      immediate: false,
      errorCode: code,
    };
  }
}

export type ReconnectLoopOutcome =
  | { readonly action: "stop" }
  | { readonly action: "retry"; readonly resetBackoff: boolean };

export function startAbortableReconnectLoop(options: {
  readonly runAttempt: (
    signal: AbortSignal,
    isReconnect: boolean,
  ) => Promise<ReconnectLoopOutcome>;
  readonly onBeforeRetry?: () => void;
  readonly initialBackoffMs: number;
  readonly maxBackoffMs: number;
  readonly waitForReconnect?: (delayMs: number, signal: AbortSignal) => Promise<void>;
}): { readonly stop: () => void; readonly done: Promise<void> } {
  const controller = new AbortController();
  const waitFn = options.waitForReconnect ?? waitForReconnectDelay;
  const done = (async (): Promise<void> => {
    let attempt = 0;
    let hasEverConnected = false;
    while (!isSignalAborted(controller.signal)) {
      const outcome = await options.runAttempt(controller.signal, hasEverConnected);
      if (outcome.action === "stop" || isSignalAborted(controller.signal)) return;
      if (outcome.resetBackoff) hasEverConnected = true;
      attempt = outcome.resetBackoff ? 1 : attempt + 1;
      options.onBeforeRetry?.();
      await waitFn(
        computeReconnectBackoffMs(Math.max(0, attempt - 1), options.initialBackoffMs, options.maxBackoffMs),
        controller.signal,
      );
    }
  })();
  return createAbortableStreamHandle(controller, done);
}

function createAbortableStreamHandle(
  controller: AbortController,
  done: Promise<void>,
): { readonly stop: () => void; readonly done: Promise<void> } {
  return {
    stop(): void {
      controller.abort();
    },
    done,
  };
}

export function startBoardEventStream(options: BoardEventStreamOptions): {
  readonly stop: () => void;
  readonly done: Promise<void>;
} {
  const controller = new AbortController();
  const initialMs = options.initialBackoffMs ?? DEFAULT_INITIAL_BACKOFF_MS;
  const maxMs = options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
  const waitFn = options.waitForReconnect ?? waitForReconnectDelay;
  const now = options.now ?? Date.now;

  const done = (async (): Promise<void> => {
    let attempt = 0;
    let consecutiveResyncs = 0;
    while (!isSignalAborted(controller.signal)) {
      options.store.setConnectionState(
        attempt === 0 ? "connecting" : "reconnecting",
        now(),
      );
      const outcome = await runSingleAttempt(options, controller.signal, now);
      if (outcome.action === "stop") {
        return;
      }
      options.store.setConnectionState("reconnecting", now());
      if (outcome.immediate) {
        consecutiveResyncs += 1;
        attempt = consecutiveResyncs;
        if (consecutiveResyncs > 1) {
          await waitFn(
            computeReconnectBackoffMs(consecutiveResyncs - 2, initialMs, maxMs),
            controller.signal,
          );
        }
        continue;
      }
      consecutiveResyncs = 0;
      attempt = outcome.resetBackoff ? 1 : attempt + 1;
      await waitFn(
        computeReconnectBackoffMs(Math.max(0, attempt - 1), initialMs, maxMs),
        controller.signal,
      );
    }
  })();

  return createAbortableStreamHandle(controller, done);
}
