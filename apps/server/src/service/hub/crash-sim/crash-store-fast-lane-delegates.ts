import type { HubStoragePort } from "../../../adapters/sqlite-hub-types.ts";

export type FastLaneCrashDelegates = Pick<
  HubStoragePort,
  | "setRetiringTranscriptFilePath"
  | "listRetiringNeedingTokenSync"
  | "markRetiringTokenSyncDone"
  | "recordRetiringTokenSyncRetry"
  | "upsertFastLaneTask"
  | "getFastLaneTask"
  | "listFastLaneTasks"
  | "updateFastLaneTaskMeta"
  | "replaceSealedAcceptanceTests"
  | "listSealedAcceptanceTests"
  | "insertFastLaneDecision"
  | "listFastLaneDecisions"
  | "getWorkGroupTotalTokens"
>;

export function buildFastLaneCrashDelegates(
  inner: HubStoragePort,
  maybeCommit: (site: string) => void,
): FastLaneCrashDelegates {
  return {
    setRetiringTranscriptFilePath: (id: string, path: string, iso: string) => {
      const ok = inner.setRetiringTranscriptFilePath(id, path, iso);
      if (ok) maybeCommit("setRetiringTranscriptFilePath");
      return ok;
    },
    listRetiringNeedingTokenSync: () => inner.listRetiringNeedingTokenSync(),
    markRetiringTokenSyncDone: (id: string, iso: string) => {
      const ok = inner.markRetiringTokenSyncDone(id, iso);
      if (ok) maybeCommit("markRetiringTokenSyncDone");
      return ok;
    },
    recordRetiringTokenSyncRetry: (id: string, c: number, n: string | null, iso: string) => {
      const ok = inner.recordRetiringTokenSyncRetry(id, c, n, iso);
      if (ok) maybeCommit("recordRetiringTokenSyncRetry");
      return ok;
    },
    upsertFastLaneTask: (i: Parameters<HubStoragePort["upsertFastLaneTask"]>[0]) => {
      const r = inner.upsertFastLaneTask(i);
      maybeCommit("upsertFastLaneTask");
      return r;
    },
    getFastLaneTask: (wg: Parameters<HubStoragePort["getFastLaneTask"]>[0], issue: number) =>
      inner.getFastLaneTask(wg, issue),
    listFastLaneTasks: () => inner.listFastLaneTasks(),
    updateFastLaneTaskMeta: (i: Parameters<HubStoragePort["updateFastLaneTaskMeta"]>[0]) => {
      const r = inner.updateFastLaneTaskMeta(i);
      if (r !== null) maybeCommit("updateFastLaneTaskMeta");
      return r;
    },
    replaceSealedAcceptanceTests: (i: Parameters<HubStoragePort["replaceSealedAcceptanceTests"]>[0]) => {
      const r = inner.replaceSealedAcceptanceTests(i);
      maybeCommit("replaceSealedAcceptanceTests");
      return r;
    },
    listSealedAcceptanceTests: (wg: Parameters<HubStoragePort["listSealedAcceptanceTests"]>[0], issue: number) =>
      inner.listSealedAcceptanceTests(wg, issue),
    insertFastLaneDecision: (i: Parameters<HubStoragePort["insertFastLaneDecision"]>[0]) => {
      const r = inner.insertFastLaneDecision(i);
      maybeCommit("insertFastLaneDecision");
      return r;
    },
    listFastLaneDecisions: (wg: Parameters<HubStoragePort["listFastLaneDecisions"]>[0]) =>
      inner.listFastLaneDecisions(wg),
    getWorkGroupTotalTokens: (wg: Parameters<HubStoragePort["getWorkGroupTotalTokens"]>[0]) =>
      inner.getWorkGroupTotalTokens(wg),
  };
}
