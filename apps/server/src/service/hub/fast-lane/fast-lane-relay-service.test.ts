import {
  AgentIdSchema, RoleInstanceIdSchema, TerminalIdSchema, deriveRemoteProjectId,
  type AgentId, type AgentProvider, type Identity, type RoleInstanceId, type RoleKind, type WorkGroupId,
} from "@orca-board/contract";
import { expect, it } from "vitest";
import { loadServerConfig } from "../../../adapters/config.ts";
import type { GithubMergeGatePort, PullRequestInspectionSnapshot } from "../../../adapters/github-merge-adapter.ts";
import type { ServerLogger } from "../../../adapters/logger.ts";
import { createSqliteStoreBundle } from "../../../adapters/sqlite-store-bundle.ts";
import type { StoragePort } from "../../../adapters/sqlite-types.ts";
import { createTaskAccountingService } from "../accounting/task-accounting-service.ts";
import { createHubService } from "../hub-service.ts";
import type { HubRoleRuntimePort } from "../hub-types.ts";
import { createFastLaneRelayService } from "./fast-lane-relay-service.ts";
import type { FastLaneRoleControlPort } from "./fast-lane-types.ts";

const PROJECT_ID = deriveRemoteProjectId("https://github.com/ng-technology-llc/orca-board.git") ?? "";
const SHA_1 = "1111111111111111111111111111111111111111";
const SHA_2 = "2222222222222222222222222222222222222222";
const BLOB_1 = "3333333333333333333333333333333333333333";
const HASH_1 = "a".repeat(64);
const TEST_PATH = "apps/board/src/row.acceptance.test.tsx";
const CODE_PATH = "apps/board/src/row.tsx";

function createSilentLogger(): ServerLogger {
  return {
    debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined,
    operation: () => undefined, usage: () => undefined, registerRemoteMachines: () => undefined, getDroppedCount: () => 0,
  };
}

function buildRoleControl(params: {
  readonly store: StoragePort;
  readonly now: () => Date;
  readonly maxWorkers?: number;
  readonly conversationTextByRole?: Partial<Record<RoleKind, string>>;
}) {
  const { store, now, maxWorkers = 3, conversationTextByRole } = params;
  const spawnedRoles: Array<{ readonly role: RoleKind; readonly roleInstanceId: RoleInstanceId; readonly agentId: AgentId; readonly provider: AgentProvider }> = [];
  const stoppedRoleIds: RoleInstanceId[] = [];
  let seq = 0;

  const roleControl: FastLaneRoleControlPort = {
    spawnRole: (input) => {
      const runningWorkers = store.roleRuntime
        .listRoleInstances(false)
        .filter((r) => r.roleInstance.role === "worker").length;
      if (input.role === "worker" && runningWorkers >= maxWorkers) {
        return Promise.resolve({ ok: false, code: "ROLE_CONCURRENCY_LIMIT_REACHED", role: "worker", limit: maxWorkers });
      }
      seq += 1;
      const provider: AgentProvider = input.role === "worker" ? "agy" : "claude_code";
      const roleInstanceId = RoleInstanceIdSchema.parse(`rol:test${String(seq).padStart(6, "0")}`);
      const agentId = AgentIdSchema.parse(`m2:term-${String(seq)}`);
      const terminalId = TerminalIdSchema.parse(`m2:term-${String(seq)}`);
      store.roleRuntime.upsertRoleInstance({
        roleInstance: {
          roleInstanceId, agentId, terminalId, machineCode: "m2", isolationMode: "ai_account",
          projectId: input.projectId, role: input.role, workGroupId: input.workGroupId, issueNumber: input.issueNumber,
          provider, configuredModel: provider === "agy" ? "gemini-4-neon-high" : "claude-opus-5-5",
          verifiedModel: provider === "agy" ? "gemini-4-neon-high" : "claude-opus-5-5",
          modelVerificationStatus: "matched", accountSlot: 1, singleProviderFallback: false,
          lifecycleState: "running", wakeCount: 0, maxWakeCount: 30, bypassTurnCount: 0, maxBypassTurnCount: 3,
          startedAt: now().toISOString(), stoppedAt: null,
        },
        roleSlotKey: `slot:${input.role}:${String(seq)}`,
        configuredModelRaw: provider === "agy" ? "Gemini 4 Neon (High)" : "claude-opus-5-5",
        configuredEffort: null, exhaustedSlots: [], workingDir: "/tmp/repo",
        stagedLocation: "remote", stagedMachineName: "ai-box", stagedDirPath: "/tmp/staged",
        logFilePath: null, stopFailureFilePath: null, updatedAt: now().toISOString(),
      });
      spawnedRoles.push({ role: input.role, roleInstanceId, agentId, provider });
      return Promise.resolve({
        ok: true, output: { roleInstance: { roleInstanceId, agentId, terminalId, provider, singleProviderFallback: false } },
      });
    },
    stopRole: (input) => {
      stoppedRoleIds.push(input.roleInstanceId);
      store.roleRuntime.updateRoleLifecycle({
        roleInstanceId: input.roleInstanceId, lifecycleState: "stopped", stoppedAt: now().toISOString(), updatedAt: now().toISOString(),
      });
      return Promise.resolve({ ok: true });
    },
    readRoleConversationText: (req) => {
      const role = store.roleRuntime.getRoleInstanceByAgentId(req.agentId)?.roleInstance.role;
      return Promise.resolve(role !== undefined ? (conversationTextByRole?.[role] ?? null) : null);
    },
  };
  return { roleControl, spawnedRoles, stoppedRoleIds };
}

async function createTestHub(
  store: StoragePort,
  stateWriter: ReturnType<typeof createSqliteStoreBundle>["stateWriter"],
  now: () => Date,
) {
  const hubRuntime: HubRoleRuntimePort = {
    dispatchWake: () => Promise.resolve({ delivered: true }),
    confirmWakeRead: () => Promise.resolve(true),
    stopRoleForBreaker: () => Promise.resolve(),
    getAgentRuntimeSnapshot: (agentId) => ({
      agentId, terminalId: TerminalIdSchema.parse(agentId), status: "idle", busy: false, turn: 1, statusChangedAtMs: now().getTime(),
    }),
  };
  const hub = createHubService({
    hubStore: store.hub, stateWriter, runtime: hubRuntime,
    factProbe: {
      probeAgentFacts: () => Promise.resolve({ status: "working", statusChangedAtMs: now().getTime(), processAlive: true, screenDigest: "s", conversationLastWriteMs: now().getTime() }),
    },
    externalSnapshot: {
      fetchHerdrSnapshot: () => Promise.resolve({ seq: 0, terminals: [] }),
      fetchGitHubSnapshot: () => Promise.resolve([]),
    },
    limits: { stuckAlarmMs: 30_000, maxWakesPerRole: 30, roleTimeoutMs: 600_000, maxBypassTurnsPerRole: 3, reconcileTimeoutMs: 5_000 },
    logger: createSilentLogger(), now,
  });
  await hub.start();
  return hub;
}

async function createFastLaneHarness(options?: {
  readonly snapshotOverride?: Partial<PullRequestInspectionSnapshot>;
  readonly conversationTextByRole?: Partial<Record<RoleKind, string>>;
  readonly maxWorkers?: number;
}) {
  const { store, stateWriter, frontGateStore } = createSqliteStoreBundle({ dbFile: ":memory:", backupsDir: "/tmp/unused" });
  frontGateStore.registerProjectRepo({
    projectId: PROJECT_ID, githubRepo: "ng-technology-llc/orca-board",
    remoteUrl: "https://github.com/ng-technology-llc/orca-board.git", updatedAt: "2026-12-07T18:00:00Z",
  });
  let clockMs = Date.parse("2026-12-07T18:00:00Z");
  const now = () => new Date(clockMs);
  const config = loadServerConfig({ env: { ORCA_HOME: "/tmp/orca-fast-lane-unit" } });
  const mergeCalls: Array<{ readonly prNumber: number; readonly expectedHeadSha: string }> = [];
  const hub = await createTestHub(store, stateWriter, now);
  const { roleControl, spawnedRoles, stoppedRoleIds } = buildRoleControl({
    store, now,
    ...(options?.maxWorkers !== undefined ? { maxWorkers: options.maxWorkers } : {}),
    ...(options?.conversationTextByRole !== undefined ? { conversationTextByRole: options.conversationTextByRole } : {}),
  });
  const githubMergeGate: GithubMergeGatePort = {
    inspectPullRequest: ({ prNumber }) => Promise.resolve({
      ok: true,
      snapshot: {
        prNumber, headSha: SHA_1, mergeable: true, merged: false, ciAllGreen: true, ciGuardPassed: true,
        ciExecutedTestPaths: [TEST_PATH], ciBugReproFailedOnBase: null, changedPaths: [CODE_PATH, TEST_PATH],
        observedAcceptanceFiles: [{ path: TEST_PATH, blobOid: BLOB_1, sha256: HASH_1, mode: "100644", status: "added" }],
        allCommitsPreserveNoreply: true, ...options?.snapshotOverride,
      },
    }),
    executeRebaseMerge: ({ prNumber, expectedHeadSha }) => {
      mergeCalls.push({ prNumber, expectedHeadSha });
      return Promise.resolve({ ok: true, mergeCommitSha: SHA_2 });
    },
  };
  const accounting = createTaskAccountingService({ store: store.taskAccounting, now });
  const relay = createFastLaneRelayService({
    hub, store, frontGateStore, githubMergeGate, roleControl, accounting,
    loadLiveConfig: () => config, logger: createSilentLogger(), now,
  });
  return {
    store, frontGateStore, hub, relay, accounting, spawnedRoles, stoppedRoleIds, mergeCalls,
    advanceMs: (ms: number) => { clockMs += ms; },
    close: async () => { await hub.stop(); store.close(); },
  };
}

function makeRoleIdentity(
  role: Exclude<RoleKind, "liaison">, workGroupId: WorkGroupId, issueNumber: number, roleInstanceId: RoleInstanceId,
): Identity {
  return { kind: "role", role, machineCode: "m2", projectId: PROJECT_ID, workGroupId, issueNumber, roleInstanceId };
}

async function runRelayThroughVerification(
  h: Awaited<ReturnType<typeof createFastLaneHarness>>,
  issueNumber: number,
  prNumber: number,
) {
  const created = await h.relay.createFastTrackWorkGroup({
    projectId: PROJECT_ID, issueNumber, title: `Task ${String(issueNumber)}`,
    goal: "Fix row", nonGoals: "None", verificationCriteria: "Tests pass", allowedPaths: [CODE_PATH, TEST_PATH],
  });
  expect(created.ok).toBe(true);
  const wgId = created.ok ? created.output.workGroupId : "m1:wg-fallback";
  const ver1 = h.spawnedRoles[h.spawnedRoles.length - 1];
  expect(await h.relay.submitRoleReport(makeRoleIdentity("verifier", wgId, issueNumber, ver1?.roleInstanceId ?? "rol:00000001"), {
    kind: "acceptance_tests_staged", workGroupId: wgId, issueNumber, commitSha: SHA_1,
    testFiles: [{ path: TEST_PATH, blobOid: BLOB_1, sha256: HASH_1, mode: "100644" }],
  })).toMatchObject({ ok: true });
  const worker = h.spawnedRoles[h.spawnedRoles.length - 1];
  h.frontGateStore.recordPushedCommit({
    projectId: PROJECT_ID, commitSha: SHA_1, branch: `feat/${String(issueNumber)}`, allNoreply: true, approvedBlockId: null, pushedAt: "2026-12-07T18:01:00Z",
  });
  expect(await h.relay.submitRoleReport(makeRoleIdentity("worker", wgId, issueNumber, worker?.roleInstanceId ?? "rol:00000002"), {
    kind: "worker_completed", workGroupId: wgId, issueNumber, prNumber, commitSha: SHA_1,
    changedPaths: [CODE_PATH, TEST_PATH], summary: "Done",
  })).toMatchObject({ ok: true });
  expect(await h.relay.handleGitHubCiUpdate({
    projectId: PROJECT_ID, workGroupId: wgId, issueNumber, prNumber, commitSha: SHA_1, passed: true,
  })).toEqual({ ok: true, output: { subTaskState: "awaiting_verification" } });
  const ver2 = h.spawnedRoles[h.spawnedRoles.length - 1];
  expect(await h.relay.submitRoleReport(makeRoleIdentity("verifier", wgId, issueNumber, ver2?.roleInstanceId ?? "rol:00000003"), {
    kind: "verification_completed", workGroupId: wgId, issueNumber, commitSha: SHA_1, verdict: "passed", feedback: "All good",
  })).toMatchObject({ ok: true });
  return wgId;
}

it("defaults to owner one-click approval, rejects stale SHA, rebase-merges on approve, and records accounting", async () => {
  const workerConv = `${JSON.stringify({ type: "PLANNER_RESPONSE", input_tokens: 4000, output_tokens: 1000, cache_read_tokens: 0 })}\n`;
  const h = await createFastLaneHarness({ conversationTextByRole: { worker: workerConv } });
  try {
    expect(h.relay.getMergePolicy().autoMergeEnabled).toBe(false);
    const wgId = await runRelayThroughVerification(h, 112, 77);
    expect(h.hub.getSubTask(wgId, 112)?.state).toBe("awaiting_owner_merge_approval");
    expect(h.mergeCalls).toHaveLength(0);

    h.advanceMs(90_000);
    expect(await h.relay.decideMerge({
      workGroupId: wgId, issueNumber: 112, expectedCommitSha: SHA_2, decision: "approve",
    })).toMatchObject({ ok: false, code: "PLAN_REVISION_CONFLICT" });

    expect(await h.relay.decideMerge({
      workGroupId: wgId, issueNumber: 112, expectedCommitSha: SHA_1, decision: "approve",
    })).toMatchObject({ ok: true, output: { merged: true, mergeCommitSha: SHA_2, subTaskState: "merged", workGroupState: "disbanded" } });
    expect(h.mergeCalls).toEqual([{ prNumber: 77, expectedHeadSha: SHA_1 }]);
    expect(h.relay.getTaskAccounting(wgId)).toMatchObject({
      ok: true,
      output: { outcome: "completed", durationMs: 90_000, ownerInterventionCount: 1, reworkRounds: 0, postMergeIssueCount: 0, tokenLedger: { effectiveTokens: 5000 } },
    });
  } finally {
    await h.close();
  }
});

it("auto-merges directly when autoMergeEnabled switch is ON and enforces worker concurrency limit (default 3)", async () => {
  const h = await createFastLaneHarness({ maxWorkers: 3 });
  try {
    expect(h.relay.setMergePolicy({ autoMergeEnabled: true }).autoMergeEnabled).toBe(true);
    const wg1 = await runRelayThroughVerification(h, 113, 88);
    expect(h.hub.getSubTask(wg1, 113)?.state).toBe("merged");
    expect(h.mergeCalls).toEqual([{ prNumber: 88, expectedHeadSha: SHA_1 }]);

    // Spawn 3 disjoint fast-track work groups up to default worker cap (3), then verify 4th fails with ROLE_CONCURRENCY_LIMIT_REACHED
    const stageResults: Array<Awaited<ReturnType<typeof h.relay.submitRoleReport>>> = [];
    for (let i = 1; i <= 4; i += 1) {
      const c = await h.relay.createFastTrackWorkGroup({
        projectId: PROJECT_ID, issueNumber: 200 + i, title: `Cap ${String(i)}`,
        goal: "g", nonGoals: "ng", verificationCriteria: "vc",
        allowedPaths: [`apps/board/src/f${String(i)}.tsx`, `apps/board/src/f${String(i)}.test.tsx`],
      });
      expect(c.ok).toBe(true);
      const wgId = c.ok ? c.output.workGroupId : "m1:wg-fallback";
      const ver = h.spawnedRoles[h.spawnedRoles.length - 1];
      stageResults.push(await h.relay.submitRoleReport(makeRoleIdentity("verifier", wgId, 200 + i, ver?.roleInstanceId ?? "rol:00000001"), {
        kind: "acceptance_tests_staged", workGroupId: wgId, issueNumber: 200 + i, commitSha: SHA_1,
        testFiles: [{ path: `apps/board/src/f${String(i)}.test.tsx`, blobOid: BLOB_1, sha256: HASH_1, mode: "100644" }],
      }));
    }
    expect(stageResults.slice(0, 3).map((r) => r.ok)).toEqual([true, true, true]);
    expect(stageResults[3]).toEqual({ ok: false, code: "ROLE_CONCURRENCY_LIMIT_REACHED", role: "worker", limit: 3 });
  } finally {
    await h.close();
  }
});

it("escalates fast-track bounds violations and executes ADR 0009 Step 7 ladder", async () => {
  const h = await createFastLaneHarness();
  try {
    const c = await h.relay.createFastTrackWorkGroup({
      projectId: PROJECT_ID, issueNumber: 114, title: "Bounds + Step 7",
      goal: "g", nonGoals: "ng", verificationCriteria: "vc", allowedPaths: [CODE_PATH, TEST_PATH],
    });
    const wg1 = c.ok ? c.output.workGroupId : "m1:wg-fallback";
    const ver1 = h.spawnedRoles[h.spawnedRoles.length - 1];
    await h.relay.submitRoleReport(makeRoleIdentity("verifier", wg1, 114, ver1?.roleInstanceId ?? "rol:00000001"), {
      kind: "acceptance_tests_staged", workGroupId: wg1, issueNumber: 114, commitSha: SHA_1,
      testFiles: [{ path: TEST_PATH, blobOid: BLOB_1, sha256: HASH_1, mode: "100644" }],
    });
    const wrk1 = h.spawnedRoles[h.spawnedRoles.length - 1];
    await h.relay.submitRoleReport(makeRoleIdentity("worker", wg1, 114, wrk1?.roleInstanceId ?? "rol:00000002"), {
      kind: "worker_completed", workGroupId: wg1, issueNumber: 114, prNumber: 89, commitSha: SHA_1,
      changedPaths: ["docs/adr/0020-segment-7-own-it-to-the-end.md"], summary: "Touched ADR",
    });
    expect(h.hub.getSubTask(wg1, 114)?.state).toBe("escalated_to_full_track");
    expect(h.hub.getWorkGroup(wg1)?.state).toBe("halted");

    const c2 = await h.relay.createFastTrackWorkGroup({
      projectId: PROJECT_ID, issueNumber: 115, title: "Step 7 task",
      goal: "g", nonGoals: "ng", verificationCriteria: "vc", allowedPaths: [CODE_PATH, TEST_PATH],
    });
    const wg2 = c2.ok ? c2.output.workGroupId : "m1:wg-fallback2";
    const ver2 = h.spawnedRoles[h.spawnedRoles.length - 1];
    await h.relay.submitRoleReport(makeRoleIdentity("verifier", wg2, 115, ver2?.roleInstanceId ?? "rol:00000003"), {
      kind: "acceptance_tests_staged", workGroupId: wg2, issueNumber: 115, commitSha: SHA_1,
      testFiles: [{ path: TEST_PATH, blobOid: BLOB_1, sha256: HASH_1, mode: "100644" }],
    });
    expect(await h.relay.handleStep7Trigger({ workGroupId: wg2, issueNumber: 115, reason: "stuck" })).toEqual({ ok: true, output: { action: "restart_once" } });
    expect(h.hub.getSubTask(wg2, 115)?.state).toBe("working");
    expect(await h.relay.handleStep7Trigger({ workGroupId: wg2, issueNumber: 115, reason: "stuck" })).toEqual({ ok: true, output: { action: "invoke_diagnostician" } });
    expect(h.hub.getSubTask(wg2, 115)?.state).toBe("diagnosing");
    expect(await h.relay.handleStep7Trigger({ workGroupId: wg2, issueNumber: 115, reason: "token_budget_exceeded" })).toEqual({ ok: true, output: { action: "escalate_owner" } });
    expect(h.hub.getSubTask(wg2, 115)?.state).toBe("halted");
    expect(h.relay.getTaskAccounting(wg2)).toMatchObject({ ok: true, output: { outcome: "halted" } });
  } finally {
    await h.close();
  }
});
