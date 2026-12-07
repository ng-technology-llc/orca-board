import {
  ApproveFrontGateBlockedOutputSchema,
  GetIsolationStatusOutputSchema,
  ListFrontGateBlockedOutputSchema,
  type FrontGateBlockId,
  type FrontGateBlockedItem,
  type FrontGateFingerprint,
  type GetIsolationStatusOutput,
  type ListFrontGateBlockedOutput,
} from "@orca-board/contract";
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import {
  classifyApiError,
  type BoardApiClientBundle,
  type BoardApiErrorCode,
} from "./api-client.ts";
import type {
  FrontGateFeedbackNotice,
  FrontGateFilterStatus,
  FrontGateStore,
  FrontGateStoreSnapshot,
} from "./front-gate-store.ts";

export interface UseFrontGateControllerParams {
  readonly token: string | null;
  readonly frontGateSyncTrigger: number;
  readonly isolationSyncTrigger: number;
  readonly apiBundle: BoardApiClientBundle;
  readonly frontGateStore: FrontGateStore;
  readonly onUnauthorized: () => void;
  readonly onVersionMismatch: () => void;
}

export interface FrontGateController {
  readonly snapshot: FrontGateStoreSnapshot;
  readonly refreshBlocked: () => void;
  readonly setFilterStatus: (status: FrontGateFilterStatus) => void;
  readonly approveBlocked: (
    blockId: FrontGateBlockId,
    expectedFingerprint: FrontGateFingerprint,
  ) => void;
  readonly dismissFeedback: () => void;
}

interface SyncChannelState {
  seq: number;
  busy: boolean;
  queued: boolean;
}

interface FrontGateRuntimeState {
  token: string | null;
  readonly blocked: SyncChannelState;
  readonly isolation: SyncChannelState;
  onUnauthorized: () => void;
  onVersionMismatch: () => void;
}

type SafeResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly code: BoardApiErrorCode };

async function fetchBlockedSafe(
  apiBundle: BoardApiClientBundle,
  status: FrontGateFilterStatus,
): Promise<SafeResult<ListFrontGateBlockedOutput>> {
  try {
    const raw = await apiBundle.client.frontGate.listBlocked({ status, limit: 100 });
    const parsed = ListFrontGateBlockedOutputSchema.safeParse(raw);
    return parsed.success ? { ok: true, data: parsed.data } : { ok: false, code: "INTERNAL_ERROR" };
  } catch (err: unknown) {
    return { ok: false, code: classifyApiError(err) };
  }
}

async function fetchIsolationSafe(
  apiBundle: BoardApiClientBundle,
): Promise<SafeResult<GetIsolationStatusOutput>> {
  try {
    const raw = await apiBundle.client.frontGate.getIsolationStatus();
    const parsed = GetIsolationStatusOutputSchema.safeParse(raw);
    return parsed.success ? { ok: true, data: parsed.data } : { ok: false, code: "INTERNAL_ERROR" };
  } catch (err: unknown) {
    return { ok: false, code: classifyApiError(err) };
  }
}

async function approveBlockedSafe(
  apiBundle: BoardApiClientBundle,
  blockId: FrontGateBlockId,
  expectedFingerprint: FrontGateFingerprint,
): Promise<SafeResult<FrontGateBlockedItem>> {
  try {
    const raw = await apiBundle.client.frontGate.approveBlocked({ blockId, expectedFingerprint });
    const parsed = ApproveFrontGateBlockedOutputSchema.safeParse(raw);
    return parsed.success ? { ok: true, data: parsed.data.item } : { ok: false, code: "INTERNAL_ERROR" };
  } catch (err: unknown) {
    return { ok: false, code: classifyApiError(err) };
  }
}

function handleTerminalAuthFailure(code: BoardApiErrorCode, runtime: FrontGateRuntimeState): boolean {
  if (code === "UNAUTHORIZED") { runtime.onUnauthorized(); return true; }
  if (code === "CONTRACT_VERSION_MISMATCH") { runtime.onVersionMismatch(); return true; }
  return false;
}

function isChannelStale(runtime: FrontGateRuntimeState, ch: SyncChannelState, seq: number): boolean {
  return runtime.token === null || ch.seq !== seq;
}

function hasQueuedSync(runtime: FrontGateRuntimeState, ch: SyncChannelState): boolean {
  return ch.queued && runtime.token !== null;
}

async function drainChannelLoop(
  runtime: FrontGateRuntimeState,
  channel: SyncChannelState,
  runOnce: () => Promise<void>,
): Promise<void> {
  try {
    let keepGoing = true;
    while (keepGoing) {
      channel.queued = false;
      await runOnce();
      keepGoing = hasQueuedSync(runtime, channel);
    }
  } finally {
    channel.busy = false;
  }
}

async function syncBlockedOnce(
  apiBundle: BoardApiClientBundle,
  store: FrontGateStore,
  runtime: FrontGateRuntimeState,
): Promise<void> {
  if (runtime.token === null) return;
  const seq = runtime.blocked.seq + 1;
  runtime.blocked.seq = seq;
  store.setBlockedLoading(true);
  const outcome = await fetchBlockedSafe(apiBundle, store.getSnapshot().filterStatus);
  if (isChannelStale(runtime, runtime.blocked, seq)) return;
  if (outcome.ok) store.replaceBlockedList(outcome.data);
  else if (!handleTerminalAuthFailure(outcome.code, runtime)) store.setBlockedError(outcome.code);
}

async function syncIsolationOnce(
  apiBundle: BoardApiClientBundle,
  store: FrontGateStore,
  runtime: FrontGateRuntimeState,
): Promise<void> {
  if (runtime.token === null) return;
  const seq = runtime.isolation.seq + 1;
  runtime.isolation.seq = seq;
  const outcome = await fetchIsolationSafe(apiBundle);
  if (isChannelStale(runtime, runtime.isolation, seq)) return;
  if (outcome.ok) store.replaceIsolationStatus(outcome.data);
  else if (!handleTerminalAuthFailure(outcome.code, runtime)) store.setIsolationError(outcome.code);
}

function mapApproveErrorFeedback(
  blockId: FrontGateBlockId,
  code: BoardApiErrorCode,
): { readonly feedback: FrontGateFeedbackNotice; readonly refresh: boolean; readonly remove: boolean } {
  if (code === "BOARD_DEVICE_CREDENTIAL_REQUIRED") {
    return { feedback: { kind: "board_device_required", blockId }, refresh: false, remove: false };
  }
  if (code === "FRONT_GATE_APPROVAL_FORBIDDEN") {
    return { feedback: { kind: "approval_forbidden", blockId }, refresh: true, remove: false };
  }
  if (code === "FRONT_GATE_BLOCK_ALREADY_APPROVED") {
    return { feedback: { kind: "already_approved", blockId }, refresh: true, remove: false };
  }
  if (code === "FRONT_GATE_FINGERPRINT_MISMATCH") {
    return { feedback: { kind: "fingerprint_mismatch", blockId }, refresh: true, remove: false };
  }
  if (code === "FRONT_GATE_BLOCK_NOT_FOUND") {
    return { feedback: { kind: "not_found", blockId }, refresh: true, remove: true };
  }
  return { feedback: { kind: "error", blockId, errorCode: code }, refresh: false, remove: false };
}

async function runApproveBlocked(params: {
  readonly apiBundle: BoardApiClientBundle;
  readonly store: FrontGateStore;
  readonly runtime: FrontGateRuntimeState;
  readonly blockId: FrontGateBlockId;
  readonly expectedFingerprint: FrontGateFingerprint;
  readonly refreshBlocked: () => void;
}): Promise<void> {
  const { apiBundle, store, runtime, blockId, expectedFingerprint, refreshBlocked } = params;
  try {
    const outcome = await approveBlockedSafe(apiBundle, blockId, expectedFingerprint);
    if (runtime.token === null) return;
    if (outcome.ok) {
      store.applyApprovedItem(outcome.data);
      store.setFeedback({ kind: "approved", blockId });
      refreshBlocked();
      return;
    }
    if (handleTerminalAuthFailure(outcome.code, runtime)) return;
    const mapped = mapApproveErrorFeedback(blockId, outcome.code);
    if (mapped.remove) store.removeBlockedItem(blockId);
    store.setFeedback(mapped.feedback);
    if (mapped.refresh) refreshBlocked();
  } finally {
    store.finishApproving(blockId);
  }
}

function triggerChannelSync(
  runtime: FrontGateRuntimeState,
  channel: SyncChannelState,
  runOnce: () => Promise<void>,
  onError: (code: BoardApiErrorCode) => void,
): void {
  if (runtime.token === null) return;
  if (channel.busy) { channel.queued = true; return; }
  channel.busy = true;
  drainChannelLoop(runtime, channel, runOnce).catch((err: unknown) => {
    onError(classifyApiError(err));
  });
}

export function useFrontGateController(params: UseFrontGateControllerParams): FrontGateController {
  const { token, frontGateSyncTrigger, isolationSyncTrigger, apiBundle, frontGateStore } = params;
  const snapshot = useSyncExternalStore(
    (listener) => frontGateStore.subscribe(listener),
    () => frontGateStore.getSnapshot(),
  );
  const runtimeRef = useRef<FrontGateRuntimeState>({
    token,
    blocked: { seq: 0, busy: false, queued: false },
    isolation: { seq: 0, busy: false, queued: false },
    onUnauthorized: params.onUnauthorized,
    onVersionMismatch: params.onVersionMismatch,
  });

  useEffect(() => {
    runtimeRef.current.token = token;
    runtimeRef.current.onUnauthorized = params.onUnauthorized;
    runtimeRef.current.onVersionMismatch = params.onVersionMismatch;
  });

  const refreshBlocked = useCallback((): void => {
    const rt = runtimeRef.current;
    triggerChannelSync(rt, rt.blocked, () => syncBlockedOnce(apiBundle, frontGateStore, rt), (c) => { frontGateStore.setBlockedError(c); });
  }, [apiBundle, frontGateStore]);

  const refreshIsolation = useCallback((): void => {
    const rt = runtimeRef.current;
    triggerChannelSync(rt, rt.isolation, () => syncIsolationOnce(apiBundle, frontGateStore, rt), (c) => { frontGateStore.setIsolationError(c); });
  }, [apiBundle, frontGateStore]);

  useEffect(() => {
    if (token === null) {
      runtimeRef.current.blocked.seq += 1;
      runtimeRef.current.isolation.seq += 1;
      runtimeRef.current.blocked.queued = false;
      runtimeRef.current.isolation.queued = false;
      frontGateStore.clearAll();
      return;
    }
    if (frontGateSyncTrigger > 0) refreshBlocked();
  }, [token, frontGateSyncTrigger, frontGateStore, refreshBlocked]);

  useEffect(() => {
    if (token !== null && isolationSyncTrigger > 0) refreshIsolation();
  }, [token, isolationSyncTrigger, refreshIsolation]);

  const setFilterStatus = useCallback((status: FrontGateFilterStatus): void => {
    frontGateStore.setFilterStatus(status);
    refreshBlocked();
  }, [frontGateStore, refreshBlocked]);

  const approveBlocked = useCallback((blockId: FrontGateBlockId, expectedFingerprint: FrontGateFingerprint): void => {
    const runtime = runtimeRef.current;
    if (runtime.token === null || !frontGateStore.beginApproving(blockId)) return;
    runApproveBlocked({ apiBundle, store: frontGateStore, runtime, blockId, expectedFingerprint, refreshBlocked }).catch((err: unknown) => {
      frontGateStore.setFeedback({ kind: "error", blockId, errorCode: classifyApiError(err) });
    });
  }, [apiBundle, frontGateStore, refreshBlocked]);

  const dismissFeedback = useCallback((): void => { frontGateStore.setFeedback(null); }, [frontGateStore]);

  return { snapshot, refreshBlocked, setFilterStatus, approveBlocked, dismissFeedback };
}
