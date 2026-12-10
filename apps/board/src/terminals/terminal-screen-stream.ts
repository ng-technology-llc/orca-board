import {
  TerminalScreenStreamEventSchema,
  type TerminalId,
  type TerminalScreenStreamEvent,
  type WatchTerminalScreenInput,
} from "@orca-board/contract";
import {
  classifyApiError,
  type BoardApiErrorCode,
  type BoardContractClient,
} from "../shared/api-client.ts";
import {
  startAbortableReconnectLoop,
  type ReconnectLoopOutcome,
} from "../shared/reconnect-stream.ts";

export interface TerminalScreenStreamAdapter {
  watchScreen(
    input: WatchTerminalScreenInput,
    options: { readonly signal: AbortSignal },
  ): Promise<AsyncIterable<TerminalScreenStreamEvent>>;
}

export interface TerminalScreenStreamOptions {
  readonly terminalId: TerminalId;
  readonly adapter: TerminalScreenStreamAdapter;
  readonly onInit: (cols: number, rows: number, isReconnect: boolean) => void;
  readonly onOutput: (base64Data: string) => void;
  readonly onResize: (cols: number, rows: number) => void;
  readonly onEnded: (reason: string) => void;
  readonly onReconnecting: () => void;
  readonly onUnauthorized: () => void;
  readonly onVersionMismatch: () => void;
  readonly initialBackoffMs?: number;
  readonly maxBackoffMs?: number;
  readonly waitForReconnect?: (delayMs: number, signal: AbortSignal) => Promise<void>;
}

const DEFAULT_INITIAL_BACKOFF_MS = 200;
const DEFAULT_MAX_BACKOFF_MS = 2_000;
const DISCONNECTED_END_REASON = "disconnected";

type AttemptOutcome = ReconnectLoopOutcome;

function isAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

export function createOrpcTerminalScreenStreamAdapter(
  client: BoardContractClient,
): TerminalScreenStreamAdapter {
  return {
    watchScreen(input, options) {
      return client.terminals.watchScreen(input, {
        signal: options.signal,
      });
    },
  };
}

function dispatchScreenEvent(
  ev: TerminalScreenStreamEvent,
  options: TerminalScreenStreamOptions,
  isReconnect: boolean,
  receivedInit: boolean,
): AttemptOutcome | null {
  switch (ev.kind) {
    case "init":
      options.onInit(ev.cols, ev.rows, isReconnect);
      return null;
    case "output":
      options.onOutput(ev.data);
      return null;
    case "resize":
      options.onResize(ev.cols, ev.rows);
      return null;
    case "end":
      if (ev.reason === DISCONNECTED_END_REASON) {
        return { action: "retry", resetBackoff: receivedInit };
      }
      options.onEnded(ev.reason);
      return { action: "stop" };
  }
}

async function consumeScreenStreamOnce(
  options: TerminalScreenStreamOptions,
  outerSignal: AbortSignal,
  isReconnect: boolean,
): Promise<AttemptOutcome> {
  const attemptController = new AbortController();
  const forwardAbort = (): void => { attemptController.abort(); };
  outerSignal.addEventListener("abort", forwardAbort, { once: true });
  let receivedInit = false;
  try {
    const stream = await options.adapter.watchScreen(
      { terminalId: options.terminalId },
      { signal: attemptController.signal },
    );
    if (isAborted(outerSignal)) return { action: "stop" };
    for await (const rawEvent of stream) {
      if (isAborted(outerSignal)) return { action: "stop" };
      const ev = TerminalScreenStreamEventSchema.parse(rawEvent);
      if (ev.kind === "init") receivedInit = true;
      const done = dispatchScreenEvent(ev, options, isReconnect, receivedInit);
      if (done !== null) return done;
    }
    return { action: "retry", resetBackoff: receivedInit };
  } finally {
    outerSignal.removeEventListener("abort", forwardAbort);
  }
}

async function runScreenAttempt(
  options: TerminalScreenStreamOptions,
  signal: AbortSignal,
  isReconnect: boolean,
): Promise<AttemptOutcome> {
  try {
    const outcome = await consumeScreenStreamOnce(options, signal, isReconnect);
    return isAborted(signal) ? { action: "stop" } : outcome;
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
    if (code === "TERMINAL_NOT_FOUND") {
      options.onEnded("not_found");
      return { action: "stop" };
    }
    return { action: "retry", resetBackoff: false };
  }
}

export function startTerminalScreenStream(
  options: TerminalScreenStreamOptions,
): { readonly stop: () => void; readonly done: Promise<void> } {
  return startAbortableReconnectLoop({
    runAttempt: (signal, isReconnect) => runScreenAttempt(options, signal, isReconnect),
    onBeforeRetry: options.onReconnecting,
    initialBackoffMs: options.initialBackoffMs ?? DEFAULT_INITIAL_BACKOFF_MS,
    maxBackoffMs: options.maxBackoffMs ?? DEFAULT_MAX_BACKOFF_MS,
    ...(options.waitForReconnect !== undefined ? { waitForReconnect: options.waitForReconnect } : {}),
  });
}
