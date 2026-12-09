import {
  IsolationStatusOutputSchema,
  type IsolationStatusOutput,
} from "@orca-board/contract";
import { useCallback, useEffect, useRef, useState } from "react";
import { classifyApiError, type BoardApiErrorCode } from "../shared/api-client.ts";
import type { BoardConnectionState } from "../agents/board-store.ts";
import type { IsolationClient } from "./isolation-client.ts";
import {
  INITIAL_ISOLATION_TRACKER_STATE,
  deriveIsolationDisplay,
  reduceIsolationTracker,
  type IsolationDisplayState,
  type IsolationFetchOutcome,
  type IsolationTimelineInput,
} from "./isolation-state.ts";

export interface UseIsolationStatusParams {
  readonly token: string | null;
  readonly isolationClient: IsolationClient | null;
  readonly eventStatus: IsolationStatusOutput | null;
  readonly eventSeq: number;
  readonly resetSeq?: number;
  readonly connectionState: BoardConnectionState;
  readonly retryDelayMs?: number;
}

export interface IsolationStatusController {
  readonly status: IsolationStatusOutput | null;
  readonly display: IsolationDisplayState;
  readonly isUnconfirmed: boolean;
  readonly isRechecking: boolean;
  readonly lastErrorCode: BoardApiErrorCode | null;
  readonly recheck: () => void;
}

const DEFAULT_RETRY_DELAY_MS = 5_000;
const MAX_RETRY_DELAY_MS = 30_000;

interface ScopedFetchRecord {
  readonly token: string;
  readonly startedAtEventSeq: number;
  readonly arrivedAtEventSeq: number;
  readonly requestSeq: number;
  readonly outcome: IsolationFetchOutcome;
}

async function callIsolationSafe(
  fn: () => Promise<IsolationStatusOutput>,
): Promise<IsolationFetchOutcome> {
  try {
    const raw = await fn();
    const parsed = IsolationStatusOutputSchema.safeParse(raw);
    return parsed.success
      ? { ok: true, status: parsed.data }
      : { ok: false, errorCode: "INTERNAL_ERROR" };
  } catch (err: unknown) {
    return { ok: false, errorCode: classifyApiError(err) };
  }
}

function buildEffectiveInputs(params: {
  readonly token: string | null;
  readonly fetchRecord: ScopedFetchRecord | null;
  readonly eventStatus: IsolationStatusOutput | null;
  readonly eventSeq: number;
}): readonly IsolationTimelineInput[] {
  if (params.token === null) return [];
  const sseInput: IsolationTimelineInput | null =
    params.eventSeq > 0
      ? params.eventStatus !== null
        ? { type: "sse_event", eventSeq: params.eventSeq, status: params.eventStatus }
        : { type: "reset", eventSeq: params.eventSeq }
      : null;
  const fetchInput: IsolationTimelineInput | null =
    params.fetchRecord !== null && params.fetchRecord.token === params.token
      ? {
          type: "fetch_result",
          startedAtEventSeq: params.fetchRecord.startedAtEventSeq,
          requestSeq: params.fetchRecord.requestSeq,
          outcome: params.fetchRecord.outcome,
        }
      : null;
  if (sseInput === null) return fetchInput !== null ? [fetchInput] : [];
  if (fetchInput === null) return [sseInput];
  return (params.fetchRecord?.arrivedAtEventSeq ?? 0) < params.eventSeq
    ? [fetchInput, sseInput]
    : [sseInput, fetchInput];
}

function useAutoRetryTimer(params: {
  readonly active: boolean;
  readonly attempt: number;
  readonly baseDelayMs: number;
  readonly onFire: () => void;
}): void {
  const { active, attempt, baseDelayMs, onFire } = params;
  useEffect(() => {
    if (!active || attempt <= 0) return;
    const delayMs = Math.min(
      baseDelayMs * 2 ** Math.min(attempt - 1, 4),
      MAX_RETRY_DELAY_MS,
    );
    const timer = globalThis.setTimeout(onFire, delayMs);
    return () => {
      globalThis.clearTimeout(timer);
    };
  }, [active, attempt, baseDelayMs, onFire]);
}

function useIsolationFetchEffect(params: {
  readonly token: string | null;
  readonly isolationClient: IsolationClient | null;
  readonly retryTick: number;
  readonly isConnected: boolean;
  readonly resetSeq: number;
  readonly eventSeqRef: { readonly current: number };
  readonly nextRequestSeqRef: { current: number };
  readonly onOutcome: (
    reqToken: string,
    startedAtEventSeq: number,
    requestSeq: number,
    outcome: IsolationFetchOutcome,
  ) => void;
}): void {
  const {
    token, isolationClient, retryTick, isConnected, resetSeq,
    eventSeqRef, nextRequestSeqRef, onOutcome,
  } = params;
  useEffect(() => {
    if (token === null || isolationClient === null) return;
    let active = true;
    const startedAtEventSeq = eventSeqRef.current;
    nextRequestSeqRef.current += 1;
    const requestSeq = nextRequestSeqRef.current;
    callIsolationSafe(() => isolationClient.getStatus())
      .then((outcome) => {
        if (active) onOutcome(token, startedAtEventSeq, requestSeq, outcome);
      })
      .catch((err: unknown) => {
        if (active) {
          onOutcome(token, startedAtEventSeq, requestSeq, {
            ok: false,
            errorCode: classifyApiError(err),
          });
        }
      });
    return () => { active = false; };
  }, [token, isolationClient, retryTick, isConnected, resetSeq, eventSeqRef, nextRequestSeqRef, onOutcome]);
}

export function useIsolationStatus(
  params: UseIsolationStatusParams,
): IsolationStatusController {
  const { token, isolationClient, eventStatus, eventSeq, connectionState } = params;
  const resetSeq = params.resetSeq ?? 0;
  const baseRetryDelayMs = params.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  const isConnected = connectionState === "connected";
  const [fetchRecord, setFetchRecord] = useState<ScopedFetchRecord | null>(null);
  const [isRechecking, setIsRechecking] = useState<boolean>(false);
  const [retryTick, setRetryTick] = useState<number>(0);
  const [retryAttempt, setRetryAttempt] = useState<number>(0);
  const eventSeqRef = useRef<number>(eventSeq);
  const nextRequestSeqRef = useRef<number>(0);

  useEffect(() => { eventSeqRef.current = eventSeq; }, [eventSeq]);

  const applyOutcome = useCallback(
    (reqToken: string, startedAtEventSeq: number, requestSeq: number, outcome: IsolationFetchOutcome): void => {
      const arrivedAtEventSeq = eventSeqRef.current;
      setFetchRecord((prev) =>
        prev !== null && prev.token === reqToken && requestSeq < prev.requestSeq && outcome.ok
          ? prev
          : { token: reqToken, startedAtEventSeq, arrivedAtEventSeq, requestSeq, outcome },
      );
      setRetryAttempt(!outcome.ok || outcome.status.state === "unchecked" ? (n) => n + 1 : 0);
    },
    [],
  );

  useIsolationFetchEffect({
    token, isolationClient, retryTick, isConnected, resetSeq,
    eventSeqRef, nextRequestSeqRef, onOutcome: applyOutcome,
  });

  const inputs = buildEffectiveInputs({ token, fetchRecord, eventStatus, eventSeq });
  const trackerState = inputs.reduce(reduceIsolationTracker, INITIAL_ISOLATION_TRACKER_STATE);
  const display = deriveIsolationDisplay(trackerState);
  const isUnconfirmed = token !== null && display.kind === "unconfirmed";
  const status = display.kind === "unconfirmed" ? null : display.status;
  const lastErrorCode = trackerState.lastErrorCode;
  const lastFetchFailed = fetchRecord !== null && fetchRecord.token === token && !fetchRecord.outcome.ok;

  const fireRetry = useCallback(() => { setRetryTick((n) => n + 1); }, []);
  useAutoRetryTimer({
    active: token !== null && isolationClient !== null && (isUnconfirmed || lastErrorCode !== null || lastFetchFailed),
    attempt: retryAttempt, baseDelayMs: baseRetryDelayMs, onFire: fireRetry,
  });

  const recheck = useCallback(() => {
    if (token === null || isolationClient === null || isRechecking) return;
    const startedAtEventSeq = eventSeqRef.current;
    nextRequestSeqRef.current += 1;
    const requestSeq = nextRequestSeqRef.current;
    setIsRechecking(true);
    callIsolationSafe(() => isolationClient.runCheck())
      .then((outcome) => { applyOutcome(token, startedAtEventSeq, requestSeq, outcome); setIsRechecking(false); })
      .catch((err: unknown) => {
        applyOutcome(token, startedAtEventSeq, requestSeq, { ok: false, errorCode: classifyApiError(err) });
        setIsRechecking(false);
      });
  }, [token, isolationClient, isRechecking, applyOutcome]);

  return { status, display, isUnconfirmed, isRechecking, lastErrorCode, recheck };
}
