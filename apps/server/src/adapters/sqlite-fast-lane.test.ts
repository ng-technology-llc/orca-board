import { deriveRemoteProjectId } from "@orca-board/contract";
import { expect, it } from "vitest";
import { createSqliteStoreBundle } from "./sqlite-store-bundle.ts";

const PROJECT_ID = deriveRemoteProjectId("https://github.com/ng-technology-llc/orca-board.git") ?? "";
const SHA_1 = "1111111111111111111111111111111111111111";
const SHA_2 = "2222222222222222222222222222222222222222";
const FILE_HASH = "a".repeat(64);
const TS = "2026-12-07T17:00:00Z";

it("seals acceptance test manifests once, rejects overwrites, and records pushed commit SHAs", () => {
  const { store, frontGateStore } = createSqliteStoreBundle({ dbFile: ":memory:", backupsDir: "/tmp/unused" });
  try {
    const first = store.fastLane.sealAcceptanceManifest({
      workGroupId: "m1:wg-112",
      issueNumber: 112,
      commitSha: SHA_1,
      testFiles: [{ path: "apps/server/src/example.test.ts", blobOid: SHA_1, sha256: FILE_HASH, mode: "100644" }],
      sealedByRoleInstanceId: "rol:ver100001",
      sealedAt: TS,
    });
    expect(first).toBe(true);
    const second = store.fastLane.sealAcceptanceManifest({
      workGroupId: "m1:wg-112",
      issueNumber: 112,
      commitSha: SHA_2,
      testFiles: [{ path: "apps/server/src/tampered.test.ts", blobOid: SHA_2, sha256: FILE_HASH, mode: "100644" }],
      sealedByRoleInstanceId: "rol:wrk100001",
      sealedAt: TS,
    });
    expect(second).toBe(false);
    expect(store.fastLane.getAcceptanceManifest("m1:wg-112", 112)?.commitSha).toBe(SHA_1);

    frontGateStore.recordPushedCommit({
      projectId: PROJECT_ID, commitSha: SHA_1, branch: "feat/112-fast-lane",
      allNoreply: true, approvedBlockId: null, pushedAt: TS,
    });
    expect(frontGateStore.getVerifiedPushedCommit(PROJECT_ID, SHA_1)?.allNoreply).toBe(true);
    expect(frontGateStore.getVerifiedPushedCommit(PROJECT_ID, SHA_2)).toBeNull();
  } finally {
    store.close();
  }
});

it("persists fast-lane specs, merge policy overrides, and step 7 recovery records", () => {
  const { store } = createSqliteStoreBundle({ dbFile: ":memory:", backupsDir: "/tmp/unused" });
  try {
    store.fastLane.saveWorkGroupSpec({
      workGroupId: "m1:wg-112", projectId: PROJECT_ID, issueNumber: 112, title: "Fast lane task",
      goal: "Ship fix", nonGoals: "No schema change", verificationCriteria: "Unit tests green",
      allowedPaths: ["apps/board/src/row.tsx"], isBugFix: false, tokenBudgetLimit: 1_000_000,
      allowUnisolatedFallback: false, escalatedFromFastTrack: false, escalationReason: null,
      scopeLocked: true, scopeRevision: 1, createdAt: TS, updatedAt: TS,
    });
    expect(store.fastLane.getWorkGroupSpec("m1:wg-112")?.scopeLocked).toBe(true);
    expect(store.fastLane.getMergePolicyOverride()).toBeNull();
    store.fastLane.setMergePolicyOverride(true, TS);
    expect(store.fastLane.getMergePolicyOverride()?.autoMergeEnabled).toBe(true);
    store.fastLane.upsertStep7Recovery({
      workGroupId: "m1:wg-112", issueNumber: 112, restartAttempted: true,
      diagnosticianInvoked: false, escalatedToOwner: false, lastTriggerReason: "stuck", updatedAt: TS,
    });
    expect(store.fastLane.getStep7Recovery("m1:wg-112", 112)?.restartAttempted).toBe(true);
  } finally {
    store.close();
  }
});
