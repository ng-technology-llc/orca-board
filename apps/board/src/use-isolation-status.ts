import {
  IsolationStatusOutputSchema,
  type IsolationStatusOutput,
} from "@orca-board/contract";
import { useCallback, useEffect, useRef, useState } from "react";
import { classifyApiError, type BoardApiErrorCode } from "./api-client.ts";
import type { BoardConnectionState } from "./board-store.ts";
import type { IsolationClient } from "./isolation-client.ts";

export interface UseIsolationStatusParams {
  readonly token: string | null;
  readonly isolationClient: IsolationClient | null;
  readonly eventStatus: IsolationStatusOutput | null;
  readonly eventSeq: number;
  readonly connectionState: BoardConnectionState;
  readonly retryDelayMs?: number;
}

export interface IsolationStatusController {
  readonly status: IsolationStatusOutput | null;
  readonly isUnconfirmed: boolean;
  readonly isRechecking: boolean;
  readonly lastErrorCode: BoardApiErrorCode | null;
  readonly recheck: () => void;
}

const DEFAULT_RETRY_DELAY_MS = 5_000;
const MAX_RETRY_DELAY_MS = 30_000;

type IsolationFetchOutcome =
  | { readonly ok: true; readonly data: IsolationStatusOutput }
  | { readonly ok: false; readonly code: BoardApiErrorCode };

async function callIsolationSafe(
  fn: () => Promise<IsolationStatusOutput>,
): Promise<IsolationFetchOutcome> {
  try {
    const raw = await fn();
    const parsed = IsolationStatusOutputSchema.safeParse(raw);
    return parsed.success
      ? { ok: true, data: parsed.data }
      : { ok: false, code: "INTERNAL_ERROR" };
  } catch (err: unknown) {
    return { ok: false, code: classifyApiError(err) };
  }
}

interface ScopedFetchedState {
  readonly token: string;
  readonly status: IsolationStatusOutput;
  readonly appliedAtEventSeq: number;
}

function resolveEffectiveStatus(params: {
  readonly token: string | null;
  readonly fetched: ScopedFetchedState | null;
  readonly eventStatus: IsolationStatusOutput | null;
  readonly eventSeq: number;
}): IsolationStatusOutput | null {
  if (params.token === null) return null;
  const validFetched =
    params.fetched !== null && params.fetched.token === params.token
      ? params.fetched
      : null;
  if (
    params.eventStatus !== null &&
    (validFetched === null || params.eventSeq > validFetched.appliedAtEventSeq)
  ) {
    return params.eventStatus;
  }
  return validFetched?.status ?? null;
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

export function useIsolationStatus(
  params: UseIsolationStatusParams,
): IsolationStatusController {
  const { token, isolationClient, eventStatus, eventSeq, connectionState } = params;
  const baseRetryDelayMs = params.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
  const isConnected = connectionState === "connected";
  const [fetched, setFetched] = useState<ScopedFetchedState | null>(null);
  const [isRechecking, setIsRechecking] = useState<boolean>(false);
  const [lastErrorCode, setLastErrorCode] = useState<BoardApiErrorCode | null>(null);
  const [retryTick, setRetryTick] = useState<number>(0);
  const [retryAttempt, setRetryAttempt] = useState<number>(0);
  const eventSeqRef = useRef<number>(eventSeq);

  useEffect(() => {
    eventSeqRef.current = eventSeq;
  }, [eventSeq]);

  const applyOutcome = useCallback((reqToken: string, outcome: IsolationFetchOutcome): void => {
    if (outcome.ok) {
      setFetched({ token: reqToken, status: outcome.data, appliedAtEventSeq: eventSeqRef.current });
      setLastErrorCode(null);
      setRetryAttempt(outcome.data.state === "unchecked" ? (n) => n + 1 : 0);
      return;
    }
    setLastErrorCode(outcome.code);
    setRetryAttempt((n) => n + 1);
  }, []);

  useEffect(() => {
    if (token === null || isolationClient === null) return;
    let active = true;
    callIsolationSafe(() => isolationClient.getStatus())
      .then((outcome) => { if (active) applyOutcome(token, outcome); })
      .catch((err: unknown) => {
        if (active) applyOutcome(token, { ok: false, code: classifyApiError(err) });
      });
    return () => { active = false; };
  }, [token, isolationClient, retryTick, isConnected, applyOutcome]);

  const effectiveStatus = resolveEffectiveStatus({ token, fetched, eventStatus, eventSeq });
  const isUnconfirmed =
    token !== null && (effectiveStatus === null || effectiveStatus.state === "unchecked");
  const fireRetry = useCallback(() => { setRetryTick((n) => n + 1); }, []);
  useAutoRetryTimer({
    active: token !== null && isolationClient !== null && (isUnconfirmed || lastErrorCode !== null),
    attempt: retryAttempt,
    baseDelayMs: baseRetryDelayMs,
    onFire: fireRetry,
  });

  const recheck = useCallback(() => {
    if (token === null || isolationClient === null || isRechecking) return;
    setIsRechecking(true);
    callIsolationSafe(() => isolationClient.runCheck())
      .then((outcome) => { applyOutcome(token, outcome); setIsRechecking(false); })
      .catch((err: unknown) => {
        applyOutcome(token, { ok: false, code: classifyApiError(err) });
        setIsRechecking(false);
      });
  }, [token, isolationClient, isRechecking, applyOutcome]);

  return { status: effectiveStatus, isUnconfirmed, isRechecking, lastErrorCode, recheck };
}
