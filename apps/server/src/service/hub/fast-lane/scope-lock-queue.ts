import type { ProjectId, WorkGroupId } from "@orca-board/contract";
import type { FastLaneStoragePort } from "../../../adapters/sqlite-fast-lane.ts";
import type { HubStoragePort } from "../../../adapters/sqlite-hub-types.ts";
import { doScopesOverlap } from "../merge-gate/fast-track-bounds.ts";

export interface ScopeLockDecision {
  readonly acquired: boolean;
  readonly queuedBehindWorkGroupIds: readonly WorkGroupId[];
}

function isBlockingState(state: string): boolean {
  return state !== "completed" && state !== "disbanded" && state !== "halted";
}

export function tryAcquireScopeLock(params: {
  readonly hubStore: HubStoragePort;
  readonly fastLaneStore: FastLaneStoragePort;
  readonly projectId: ProjectId;
  readonly workGroupId: WorkGroupId;
  readonly allowedPaths: readonly string[];
  readonly nowIso: string;
}): ScopeLockDecision {
  const specs = params.fastLaneStore.listWorkGroupSpecs(params.projectId);
  const blockingIds: WorkGroupId[] = [];
  for (const other of specs) {
    if (other.workGroupId === params.workGroupId || !other.scopeLocked) continue;
    const wg = params.hubStore.getWorkGroup(other.workGroupId);
    if (wg === null || !isBlockingState(wg.state)) continue;
    if (doScopesOverlap(params.allowedPaths, other.allowedPaths)) {
      blockingIds.push(other.workGroupId);
    }
  }
  if (blockingIds.length > 0) {
    params.fastLaneStore.setWorkGroupScopeLocked(params.workGroupId, false, params.nowIso);
    return { acquired: false, queuedBehindWorkGroupIds: blockingIds };
  }
  params.fastLaneStore.setWorkGroupScopeLocked(params.workGroupId, true, params.nowIso);
  return { acquired: true, queuedBehindWorkGroupIds: [] };
}

/**
 * Releases the work group's scope lock and promotes any queued work groups
 * in FIFO creation order whose scopes no longer overlap with active locks.
 */
export function releaseScopeLockAndFindPromotable(params: {
  readonly hubStore: HubStoragePort;
  readonly fastLaneStore: FastLaneStoragePort;
  readonly projectId: ProjectId;
  readonly workGroupId: WorkGroupId;
  readonly nowIso: string;
}): readonly { readonly workGroupId: WorkGroupId; readonly issueNumber: number }[] {
  params.fastLaneStore.setWorkGroupScopeLocked(params.workGroupId, false, params.nowIso);
  const specs = params.fastLaneStore.listWorkGroupSpecs(params.projectId);
  const promoted: Array<{ readonly workGroupId: WorkGroupId; readonly issueNumber: number }> = [];

  for (const spec of specs) {
    if (spec.workGroupId === params.workGroupId || spec.scopeLocked || spec.escalatedFromFastTrack) {
      continue;
    }
    const wg = params.hubStore.getWorkGroup(spec.workGroupId);
    if (wg === null || wg.state !== "awaiting_scope_lock") continue;
    const attempt = tryAcquireScopeLock({
      hubStore: params.hubStore,
      fastLaneStore: params.fastLaneStore,
      projectId: params.projectId,
      workGroupId: spec.workGroupId,
      allowedPaths: spec.allowedPaths,
      nowIso: params.nowIso,
    });
    if (attempt.acquired) {
      promoted.push({ workGroupId: spec.workGroupId, issueNumber: spec.issueNumber });
    }
  }
  return promoted;
}
