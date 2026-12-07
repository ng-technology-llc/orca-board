import {
  ConversationEventSchema,
  type AgentId,
  type ConversationEvent,
  type SubscribeConversationInput,
} from "@orca-board/contract";
import {
  classifyApiError,
  type BoardApiErrorCode,
  type BoardContractClient,
} from "./api-client.ts";
import type { ConversationStore } from "./conversation-store.ts";
import {
  computeReconnectBackoffMs,
  createAbortableStreamHandle,
  waitForReconnectDelay,
} from "./event-stream.ts";

export interface ConversationStreamAdapter {
  subscribeConversation(
    input: SubscribeConversationInput,
    options: { readonly signal: AbortSignal; readonly lastEventId?: string },
  ): Promise<AsyncIterable<ConversationEvent>>;
}

export interface ConversationEventStreamOptions {
  readonly agentId: AgentId;
  readonly adapter: ConversationStreamAdapter;
  readonly store: ConversationStore;
  readonly onReloadRequired: () => Promise<void>;
  readonly onUnauthorized: () => void;
  readonly onVersionMismatch: () => void;
  readonly initialBackoffMs?: number;
  readonly maxBackoffMs?: number;
  readonly waitForReconnect?: (
    delayMs: number,
    signal: AbortSignal,
  ) => Promise<void>;
}

const DEFAULT_INITIAL_BACKOFF_MS = 500;
const DEFAULT_MAX_BACKOFF_MS = 10_000;

function isAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

export function createOrpcConversationStreamAdapter(
  client: BoardContractClient,
): ConversationStreamAdapter {
  return {
    subscribeConversation(input, options) {
      return client.conversations.subscribe(input, {
        signal: options.signal,
        context:
          options.lastEventId !== undefined
            ? { lastEventId: options.lastEventId }
            : {},
      });
    },
  };
}

type AttemptOutcome =
  | { readonly action: "stop" }
  | {
      readonly action: "retry";
      readonly resetBackoff: boolean;
      readonly reloadFirst: boolean;
    };

async function consumeConversationStreamOnce(
  options: ConversationEventStreamOptions,
  outerSignal: AbortSignal,
): Promise<{ readonly connected: boolean; readonly reloadRequested: boolean }> {
  const attemptController = new AbortController();
  const forwardAbort = (): void => {
    attemptController.abort();
  };
  outerSignal.addEventListener("abort", forwardAbort, { once: true });
  try {
    const afterSeq = options.store.getSnapshot().conversationSeq;
    const input: SubscribeConversationInput =
      afterSeq !== null
        ? { agentId: options.agentId, afterSeq }
        : { agentId: options.agentId };
    const stream = await options.adapter.subscribeConversation(input, {
      signal: attemptController.signal,
      ...(afterSeq !== null ? { lastEventId: String(afterSeq) } : {}),
    });
    if (isAborted(outerSignal)) {
      return { connected: false, reloadRequested: false };
    }
    for await (const rawEvent of stream) {
      if (isAborted(outerSignal)) {
        return { connected: true, reloadRequested: false };
      }
      const parsed = ConversationEventSchema.parse(rawEvent);
      const status = options.store.applyEvent(parsed);
      if (status === "reload_required") {
        attemptController.abort();
        return { connected: true, reloadRequested: true };
      }
    }
    return { connected: true, reloadRequested: false };
  } finally {
    outerSignal.removeEventListener("abort", forwardAbort);
  }
}

async function runConversationAttempt(
  options: ConversationEventStreamOptions,
  signal: AbortSignal,
): Promise<AttemptOutcome> {
  try {
    const res = await consumeConversationStreamOnce(options, signal);
    if (isAborted(signal)) return { action: "stop" };
    return {
      action: "retry",
      resetBackoff: res.connected && !res.reloadRequested,
      reloadFirst: res.reloadRequested,
    };
  } catch (err: unknown) {
    if (isAborted(signal)) return { action: "stop" };
    const code: BoardApiErrorCode = classifyApiError(err);
    if (code === "UNAUTHORIZED") {
      options.onUnauthorized();
      return { action: "stop" };
    }
    if (code === "CONTRACT_VERSION_MISMATCH") {
      options.onVersionMismatch();
      return { action: "stop" };
    }
    if (code === "AGENT_NOT_FOUND") {
      options.store.setError(code);
      return { action: "stop" };
    }
    options.store.setError(code);
    return { action: "retry", resetBackoff: false, reloadFirst: false };
  }
}

async function executeReload(
  options: ConversationEventStreamOptions,
  signal: AbortSignal,
): Promise<"continue" | "stop"> {
  try {
    await options.onReloadRequired();
    return isAborted(signal) ? "stop" : "continue";
  } catch (err: unknown) {
    if (isAborted(signal)) return "stop";
    const code = classifyApiError(err);
    if (code === "UNAUTHORIZED") {
      options.onUnauthorized();
      return "stop";
    }
    if (code === "CONTRACT_VERSION_MISMATCH") {
      options.onVersionMismatch();
      return "stop";
    }
    options.store.setError(code);
    return "continue";
  }
}

export function startConversationEventStream(
  options: ConversationEventStreamOptions,
): { readonly stop: () => void; readonly done: Promise<void> } {
  const controller = new AbortController();
  const initialMs = options.initialBackoffMs ?? DEFAULT_INITIAL_BACKOFF_MS;
  const maxMs = options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS;
  const waitFn = options.waitForReconnect ?? waitForReconnectDelay;

  const done = (async (): Promise<void> => {
    let attempt = 0;
    while (!isAborted(controller.signal)) {
      const outcome = await runConversationAttempt(options, controller.signal);
      if (outcome.action === "stop") return;
      if (outcome.reloadFirst) {
        const reloadStatus = await executeReload(options, controller.signal);
        if (reloadStatus === "stop") return;
      }
      attempt = outcome.resetBackoff ? 1 : attempt + 1;
      await waitFn(
        computeReconnectBackoffMs(Math.max(0, attempt - 1), initialMs, maxMs),
        controller.signal,
      );
    }
  })();

  return createAbortableStreamHandle(controller, done);
}
