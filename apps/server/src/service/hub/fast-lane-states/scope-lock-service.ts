import type { ProjectId, WorkGroupId } from "@orca-board/contract";
import type {
  HubStoragePort,
  RequestScopeLockRecordResult,
  StoredHubScopeLock,
} from "../../../adapters/sqlite-hub-types.ts";
import type { HubReleaseScopeLockEffectInput } from "../hub-types.ts";

export interface HubScopeLockRequestInput {
  readonly projectId: ProjectId;
  readonly workGroupId: WorkGroupId;
  readonly allowedPaths: readonly string[];
}

function appendScopeLockAcquiredEventInTx(
  hubStore: HubStoragePort,
  lock: StoredHubScopeLock,
  nowIso: string,
): void {
  const key = `scope-lock:${lock.workGroupId}:${String(lock.queueSeq)}`;
  const wg = hubStore.getWorkGroup(lock.workGroupId);
  const issueNumber = wg?.issueNumber ?? null;
  hubStore.appendEvent({
    eventId: key,
    sourceKey: key,
    queueKey: `wg:${lock.workGroupId}`,
    layer: "work_group",
    triggerEvent: "scope_lock_acquired",
    projectId: lock.projectId,
    workGroupId: lock.workGroupId,
    issueNumber,
    subjectKey: key,
    payload: { queueSeq: lock.queueSeq },
    createdAt: nowIso,
  });
  if (wg?.track === "fast_track" && issueNumber !== null && hubStore.getSubTask(lock.workGroupId, issueNumber) !== null) {
    const stKey = `scope-lock:st:${lock.workGroupId}:${String(issueNumber)}:${String(lock.queueSeq)}`;
    hubStore.appendEvent({
      eventId: stKey,
      sourceKey: stKey,
      queueKey: `wg:${lock.workGroupId}`,
      layer: "sub_task",
      triggerEvent: "scope_lock_acquired",
      projectId: lock.projectId,
      workGroupId: lock.workGroupId,
      issueNumber,
      subjectKey: key,
      payload: { queueSeq: lock.queueSeq },
      createdAt: nowIso,
    });
  }
}

/**
 * Atomically checks path overlap against currently held scope locks in the same
 * project, records either `held` or `queued`, and appends `scope_lock_acquired`
 * within the same synchronous transaction when newly granted (#266 3c⑦).
 */
export function requestScopeLockAtomicInTx(
  hubStore: HubStoragePort,
  input: HubScopeLockRequestInput,
  nowIso: string,
): RequestScopeLockRecordResult {
  return hubStore.runSyncTx(() => {
    const res = hubStore.requestScopeLock({
      projectId: input.projectId,
      workGroupId: input.workGroupId,
      allowedPaths: input.allowedPaths,
      nowIso,
    });
    if (res.newlyAcquired) {
      appendScopeLockAcquiredEventInTx(hubStore, res.lock, nowIso);
    }
    return res;
  });
}

/**
 * Releases `input.workGroupId`'s scope lock row and promotes non-overlapping
 * queued work groups in FIFO order, appending 1 `scope_lock_acquired` event per
 * promoted group inside the caller's synchronous transaction (#266 3c③/3c⑦).
 */
export function releaseScopeLockAndPromoteAtomicInTx(
  hubStore: HubStoragePort,
  input: HubReleaseScopeLockEffectInput,
): readonly StoredHubScopeLock[] {
  return hubStore.runSyncTx(() => {
    const promoted = hubStore.releaseAndPromoteScopeLocks(input);
    for (const lock of promoted) {
      appendScopeLockAcquiredEventInTx(hubStore, lock, input.nowIso);
    }
    return promoted;
  });
}
