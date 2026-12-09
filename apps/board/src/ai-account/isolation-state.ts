import type { IsolationStatusOutput } from "@orca-board/contract";
import type { BoardApiErrorCode } from "../shared/api-client.ts";

export type IsolationDisplayState =
  | { readonly kind: "isolated"; readonly status: IsolationStatusOutput }
  | { readonly kind: "red"; readonly status: IsolationStatusOutput }
  | { readonly kind: "unconfirmed" };

export type IsolationFetchOutcome =
  | { readonly ok: true; readonly status: IsolationStatusOutput }
  | { readonly ok: false; readonly errorCode: BoardApiErrorCode };

export type IsolationTimelineInput =
  | { readonly type: "reset"; readonly eventSeq?: number }
  | { readonly type: "sse_event"; readonly eventSeq: number; readonly status: IsolationStatusOutput }
  | {
      readonly type: "fetch_result";
      readonly startedAtEventSeq: number;
      readonly requestSeq?: number;
      readonly outcome: IsolationFetchOutcome;
    };

export interface IsolationTrackerState {
  readonly latestEventSeq: number;
  readonly latestConfirmedEventSeq: number;
  readonly latestRequestSeq: number;
  readonly confirmedStatus: IsolationStatusOutput | null;
  readonly hasErrorSinceConfirmed: boolean;
  readonly lastErrorCode: BoardApiErrorCode | null;
}

export const INITIAL_ISOLATION_TRACKER_STATE: IsolationTrackerState = {
  latestEventSeq: 0,
  latestConfirmedEventSeq: -1,
  latestRequestSeq: 0,
  confirmedStatus: null,
  hasErrorSinceConfirmed: false,
  lastErrorCode: null,
};

function isKnownRedStatus(status: IsolationStatusOutput | null): boolean {
  if (status === null) return false;
  return (
    status.state === "unisolated_check_failed" ||
    status.state === "unisolated_not_configured" ||
    status.bannerRed
  );
}

function reduceFetchFailure(
  state: IsolationTrackerState,
  requestSeq: number,
  errorCode: BoardApiErrorCode,
): IsolationTrackerState {
  const nextReqSeq = Math.max(state.latestRequestSeq, requestSeq);
  if (isKnownRedStatus(state.confirmedStatus)) {
    return {
      ...state,
      latestRequestSeq: nextReqSeq,
      hasErrorSinceConfirmed: true,
      lastErrorCode: errorCode,
    };
  }
  return {
    ...state,
    latestRequestSeq: nextReqSeq,
    confirmedStatus: null,
    hasErrorSinceConfirmed: true,
    lastErrorCode: errorCode,
  };
}

function reduceFetchSuccess(
  state: IsolationTrackerState,
  startedAtEventSeq: number,
  requestSeq: number,
  status: IsolationStatusOutput,
): IsolationTrackerState {
  if (startedAtEventSeq < state.latestEventSeq) return state;
  if (requestSeq < state.latestRequestSeq) return state;
  return {
    latestEventSeq: state.latestEventSeq,
    latestConfirmedEventSeq: startedAtEventSeq,
    latestRequestSeq: requestSeq,
    confirmedStatus: status,
    hasErrorSinceConfirmed: false,
    lastErrorCode: null,
  };
}

/**
 * Pure fail-closed state transition for the board's isolation status banner.
 * Only a non-stale confirmed `isolated` status with zero subsequent errors or
 * newer events/resyncs may leave the banner hidden; every error, stale fetch,
 * or resync defaults fail-closed to `unconfirmed` (or preserves known `red`).
 */
export function reduceIsolationTracker(
  state: IsolationTrackerState,
  input: IsolationTimelineInput,
): IsolationTrackerState {
  switch (input.type) {
    case "reset": {
      const nextEventSeq =
        input.eventSeq !== undefined
          ? Math.max(state.latestEventSeq + 1, input.eventSeq)
          : state.latestEventSeq + 1;
      return {
        latestEventSeq: nextEventSeq,
        latestConfirmedEventSeq: -1,
        latestRequestSeq: state.latestRequestSeq,
        confirmedStatus: null,
        hasErrorSinceConfirmed: false,
        lastErrorCode: null,
      };
    }
    case "sse_event": {
      if (input.eventSeq <= state.latestEventSeq) return state;
      return {
        latestEventSeq: input.eventSeq,
        latestConfirmedEventSeq: input.eventSeq,
        latestRequestSeq: state.latestRequestSeq,
        confirmedStatus: input.status,
        hasErrorSinceConfirmed: false,
        lastErrorCode: null,
      };
    }
    case "fetch_result": {
      const reqSeq = input.requestSeq ?? state.latestRequestSeq + 1;
      return input.outcome.ok
        ? reduceFetchSuccess(state, input.startedAtEventSeq, reqSeq, input.outcome.status)
        : reduceFetchFailure(state, reqSeq, input.outcome.errorCode);
    }
  }
}

export function deriveIsolationDisplay(
  state: IsolationTrackerState,
): IsolationDisplayState {
  const status = state.confirmedStatus;
  if (status === null || status.state === "unchecked") {
    return { kind: "unconfirmed" };
  }
  if (status.bannerRed || status.state !== "isolated") {
    return { kind: "red", status };
  }
  if (
    state.hasErrorSinceConfirmed ||
    state.lastErrorCode !== null ||
    state.latestConfirmedEventSeq < state.latestEventSeq
  ) {
    return { kind: "unconfirmed" };
  }
  return { kind: "isolated", status };
}

export function evaluateIsolationDisplay(
  inputs: readonly IsolationTimelineInput[],
): IsolationDisplayState {
  let state = INITIAL_ISOLATION_TRACKER_STATE;
  for (const input of inputs) {
    state = reduceIsolationTracker(state, input);
  }
  return deriveIsolationDisplay(state);
}
