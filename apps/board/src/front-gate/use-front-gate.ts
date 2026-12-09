import type {
  FrontGateBlockId,
  FrontGateFingerprint,
} from "@orca-board/contract";
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import {
  classifyApiError,
  type BoardApiClientBundle,
  type BoardApiErrorCode,
} from "../shared/api-client.ts";
import type {
  FrontGateFilterStatus,
  FrontGateStore,
  FrontGateStoreSnapshot,
} from "./front-gate-store.ts";
import {
  approveBlockedSafe,
  fetchBlockedSafe,
  mapApproveErrorFeedback,
} from "./front-gate-sync.ts";

export interface UseFrontGateControllerParams {
  readonly token: string | null;
  readonly frontGateSyncTrigger: number;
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
  onUnauthorized: () => void;
  onVersionMismatch: () => void;
}

function handleTerminalAuthFailure(
  code: BoardApiErrorCode,
  runtime: FrontGateRuntimeState,
): boolean {
  if (code === "UNAUTHORIZED") {
    runtime.onUnauthorized();
    return true;
  }
  if (code === "CONTRACT_VERSION_MISMATCH") {
    runtime.onVersionMismatch();
    return true;
  }
  return false;
}

function isChannelStale(
  runtime: FrontGateRuntimeState,
  ch: SyncChannelState,
  seq: number,
): boolean {
  return runtime.token === null || ch.seq !== seq;
}

function hasQueuedSync(
  runtime: FrontGateRuntimeState,
  ch: SyncChannelState,
): boolean {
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
  const outcome = await fetchBlockedSafe(
    apiBundle,
    store.getSnapshot().filterStatus,
  );
  if (isChannelStale(runtime, runtime.blocked, seq)) return;
  if (outcome.ok) store.replaceBlockedList(outcome.data);
  else if (!handleTerminalAuthFailure(outcome.code, runtime)) {
    store.setBlockedError(outcome.code);
  }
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
  if (channel.busy) {
    channel.queued = true;
    return;
  }
  channel.busy = true;
  drainChannelLoop(runtime, channel, runOnce).catch((err: unknown) => {
    onError(classifyApiError(err));
  });
}

export function useFrontGateController(
  params: UseFrontGateControllerParams,
): FrontGateController {
  const { token, frontGateSyncTrigger, apiBundle, frontGateStore } = params;
  const snapshot = useSyncExternalStore(
    (listener) => frontGateStore.subscribe(listener),
    () => frontGateStore.getSnapshot(),
  );
  const runtimeRef = useRef<FrontGateRuntimeState>({
    token,
    blocked: { seq: 0, busy: false, queued: false },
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
    triggerChannelSync(rt, rt.blocked, () => syncBlockedOnce(apiBundle, frontGateStore, rt), (c) => {
      frontGateStore.setBlockedError(c);
    });
  }, [apiBundle, frontGateStore]);

  useEffect(() => {
    if (token === null) {
      runtimeRef.current.blocked.seq += 1;
      runtimeRef.current.blocked.queued = false;
      frontGateStore.clearAll();
      return;
    }
    if (frontGateSyncTrigger > 0) refreshBlocked();
  }, [token, frontGateSyncTrigger, frontGateStore, refreshBlocked]);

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
