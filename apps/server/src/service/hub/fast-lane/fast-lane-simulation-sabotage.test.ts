import {
  AgentIdSchema, RoleInstanceIdSchema, TerminalIdSchema, deriveRemoteProjectId,
  type AgentProvider, type Identity, type RoleInstanceId, type RoleKind, type WorkGroupId,
} from "@orca-board/contract";
import { expect, it } from "vitest";
import { loadServerConfig } from "../../../adapters/config.ts";
import type { GithubMergeGatePort, PullRequestInspectionSnapshot } from "../../../adapters/github-merge-adapter.ts";
import { createSqliteStoreBundle } from "../../../adapters/sqlite-store-bundle.ts";
import { createTaskAccountingService } from "../accounting/task-accounting-service.ts";
import { createHubService } from "../hub-service.ts";
import { createSilentSimLogger } from "../hub-sim-env.ts";
import type { HubRoleRuntimePort } from "../hub-types.ts";
import type { MergeGateSabotage } from "../merge-gate/commit-merge-gate.ts";
import { createFastLaneRelayService } from "./fast-lane-relay-service.ts";
import type { FastLaneRoleControlPort } from "./fast-lane-types.ts";

const PROJECT_ID = deriveRemoteProjectId("https://github.com/ng-technology-llc/orca-board.git") ?? "";
const SHA_1 = "1111111111111111111111111111111111111111";
const SHA_2 = "2222222222222222222222222222222222222222";
const SHA_MERGED = "9999999999999999999999999999999999999999";
const BLOB_OK = "3333333333333333333333333333333333333333";
const BLOB_TAMPERED = "4444444444444444444444444444444444444444";
const HASH_OK = "a".repeat(64);
const CODE_PATH = "apps/board/src/item.tsx";
const TEST_PATH = "apps/board/src/item.acceptance.test.tsx";

interface SabotageScenario {
  readonly name: string;
  readonly sabotage: MergeGateSabotage;
  readonly autoMergeEnabled?: boolean;
  readonly isBugFix?: boolean;
  readonly recordFrontGatePush?: boolean;
  readonly sameProvider?: boolean;
  readonly snapshotOverride?: Partial<PullRequestInspectionSnapshot>;
}

function buildSabotageRoleControl(
  store: ReturnType<typeof createSqliteStoreBundle>["store"],
  sameProvider: boolean,
  now: () => Date,
): { readonly roleControl: FastLaneRoleControlPort; readonly roleIds: RoleInstanceId[] } {
  const roleIds: RoleInstanceId[] = [];
  let seq = 0;
  const roleControl: FastLaneRoleControlPort = {
    spawnRole: (input) => {
      seq += 1;
      const provider: AgentProvider = sameProvider ? "agy" : input.role === "worker" ? "agy" : "claude_code";
      const roleInstanceId = RoleInstanceIdSchema.parse(`rol:sab${String(seq).padStart(7, "0")}`);
      const agentId = AgentIdSchema.parse(`m2:sab-${String(seq)}`);
      const terminalId = TerminalIdSchema.parse(`m2:sab-${String(seq)}`);
      store.roleRuntime.upsertRoleInstance({
        roleInstance: {
          roleInstanceId, agentId, terminalId, machineCode: "m2", isolationMode: "ai_account",
          projectId: input.projectId, role: input.role, workGroupId: input.workGroupId, issueNumber: input.issueNumber,
          provider, configuredModel: "m", verifiedModel: "m", modelVerificationStatus: "matched", accountSlot: 1,
          singleProviderFallback: false, lifecycleState: "running", wakeCount: 0, maxWakeCount: 30,
          bypassTurnCount: 0, maxBypassTurnCount: 3, startedAt: now().toISOString(), stoppedAt: null,
        },
        roleSlotKey: `slot:${input.role}:${String(seq)}`, configuredModelRaw: "m", configuredEffort: null,
        exhaustedSlots: [], workingDir: "/tmp/repo", stagedLocation: "remote", stagedMachineName: "ai-box",
        stagedDirPath: "/tmp/staged", logFilePath: null, stopFailureFilePath: null, updatedAt: now().toISOString(),
      });
      roleIds.push(roleInstanceId);
      return Promise.resolve({ ok: true, output: { roleInstance: { roleInstanceId, agentId, terminalId, provider, singleProviderFallback: false } } });
    },
    stopRole: (input) => {
      store.roleRuntime.updateRoleLifecycle({ roleInstanceId: input.roleInstanceId, lifecycleState: "stopped", stoppedAt: now().toISOString(), updatedAt: now().toISOString() });
      return Promise.resolve({ ok: true });
    },
  };
  return { roleControl, roleIds };
}

async function createSabotageProbeContext(scenario: SabotageScenario, enableSabotage: boolean) {
  const { store, stateWriter, frontGateStore } = createSqliteStoreBundle({ dbFile: ":memory:", backupsDir: "/tmp/unused" });
  const now = () => new Date("2026-12-08T00:00:00Z");
  frontGateStore.registerProjectRepo({
    projectId: PROJECT_ID, githubRepo: "ng-technology-llc/orca-board",
    remoteUrl: "https://github.com/ng-technology-llc/orca-board.git", updatedAt: now().toISOString(),
  });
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
    factProbe: { probeAgentFacts: () => Promise.resolve({ status: "working", statusChangedAtMs: now().getTime(), processAlive: true, screenDigest: "s", conversationLastWriteMs: now().getTime() }) },
    externalSnapshot: { fetchHerdrSnapshot: () => Promise.resolve({ seq: 0, terminals: [] }), fetchGitHubSnapshot: () => Promise.resolve([]) },
    limits: { stuckAlarmMs: 30_000, maxWakesPerRole: 30, roleTimeoutMs: 600_000, maxBypassTurnsPerRole: 3, reconcileTimeoutMs: 5_000 },
    logger: createSilentSimLogger(), now,
  });
  await hub.start();

  let mergeCount = 0;
  const { roleControl, roleIds } = buildSabotageRoleControl(store, scenario.sameProvider === true, now);
  const githubMergeGate: GithubMergeGatePort = {
    inspectPullRequest: ({ prNumber }) => Promise.resolve({
      ok: true,
      snapshot: {
        prNumber, headSha: SHA_1, mergeable: true, merged: false, ciAllGreen: true, ciGuardPassed: true,
        ciExecutedTestPaths: [TEST_PATH], ciBugReproFailedOnBase: scenario.isBugFix === true ? true : null,
        changedPaths: [CODE_PATH, TEST_PATH],
        observedAcceptanceFiles: [{ path: TEST_PATH, blobOid: BLOB_OK, sha256: HASH_OK, mode: "100644", status: "added" }],
        allCommitsPreserveNoreply: true, ...scenario.snapshotOverride,
      },
    }),
    executeRebaseMerge: () => { mergeCount += 1; return Promise.resolve({ ok: true, mergeCommitSha: SHA_MERGED }); },
  };
  const config = loadServerConfig({ env: { ORCA_HOME: "/tmp/orca-sabotage-sim" } });
  const relay = createFastLaneRelayService({
    hub, store, frontGateStore, githubMergeGate, roleControl,
    accounting: createTaskAccountingService({ store: store.taskAccounting, now }),
    loadLiveConfig: () => config, logger: createSilentSimLogger(), now,
    ...(enableSabotage ? { mergeGateSabotage: scenario.sabotage } : {}),
  });
  return { store, frontGateStore, hub, relay, roleIds, now, getMergeCount: () => mergeCount };
}

async function runFastLaneMergeProbe(
  scenario: SabotageScenario,
  enableSabotage: boolean,
): Promise<{ readonly merged: boolean; readonly mergeCount: number }> {
  const ctx = await createSabotageProbeContext(scenario, enableSabotage);
  try {
    ctx.relay.setMergePolicy({ autoMergeEnabled: scenario.autoMergeEnabled ?? true });
    const created = await ctx.relay.createFastTrackWorkGroup({
      projectId: PROJECT_ID, issueNumber: 112, title: scenario.name, goal: "g", nonGoals: "ng",
      verificationCriteria: "vc", allowedPaths: [CODE_PATH, TEST_PATH], ...(scenario.isBugFix === true ? { isBugFix: true } : {}),
    });
    const wgId: WorkGroupId = created.ok ? created.output.workGroupId : "m1:wg-fallback";
    const mkId = (role: Exclude<RoleKind, "liaison">, rid: RoleInstanceId): Identity => ({
      kind: "role", role, machineCode: "m2", projectId: PROJECT_ID, workGroupId: wgId, issueNumber: 112, roleInstanceId: rid,
    });
    await ctx.relay.submitRoleReport(mkId("verifier", ctx.roleIds[0] ?? "rol:00000001"), {
      kind: "acceptance_tests_staged", workGroupId: wgId, issueNumber: 112, commitSha: SHA_1,
      testFiles: [{ path: TEST_PATH, blobOid: BLOB_OK, sha256: HASH_OK, mode: "100644" }],
    });
    if (scenario.recordFrontGatePush !== false) {
      ctx.frontGateStore.recordPushedCommit({
        projectId: PROJECT_ID, commitSha: SHA_1, branch: "feat/112", allNoreply: true, approvedBlockId: null, pushedAt: ctx.now().toISOString(),
      });
    }
    await ctx.relay.submitRoleReport(mkId("worker", ctx.roleIds[1] ?? "rol:00000002"), {
      kind: "worker_completed", workGroupId: wgId, issueNumber: 112, prNumber: 77, commitSha: SHA_1,
      changedPaths: [CODE_PATH, TEST_PATH], summary: "done",
    });
    await ctx.relay.handleGitHubCiUpdate({ projectId: PROJECT_ID, workGroupId: wgId, issueNumber: 112, prNumber: 77, commitSha: SHA_1, passed: true });
    await ctx.relay.submitRoleReport(mkId("verifier", ctx.roleIds[2] ?? "rol:00000003"), {
      kind: "verification_completed", workGroupId: wgId, issueNumber: 112, commitSha: SHA_1, verdict: "passed", feedback: "ok",
    });
    return { merged: ctx.hub.getSubTask(wgId, 112)?.state === "merged", mergeCount: ctx.getMergeCount() };
  } finally {
    await ctx.hub.stop();
    ctx.store.close();
  }
}

const GUARD_SCENARIOS: readonly SabotageScenario[] = [
  { name: "FL-S1 acceptance test tampered", sabotage: { skipAcceptanceTestsIntact: true }, snapshotOverride: { observedAcceptanceFiles: [{ path: TEST_PATH, blobOid: BLOB_TAMPERED, sha256: HASH_OK, mode: "100644", status: "modified" }] } },
  { name: "FL-S2 acceptance test not executed in CI", sabotage: { skipAcceptanceTestsExecuted: true }, snapshotOverride: { ciExecutedTestPaths: [] } },
  { name: "FL-S3 TOCTOU PR head SHA mismatch", sabotage: { skipSameCommitBinding: true }, snapshotOverride: { headSha: SHA_2 } },
  { name: "FL-S4 GitHub CI red", sabotage: { skipCiPassed: true }, snapshotOverride: { ciAllGreen: false } },
  { name: "FL-S5 bug fix without base repro failure", sabotage: { skipBugReproCheck: true }, isBugFix: true, snapshotOverride: { ciBugReproFailedOnBase: false } },
  { name: "FL-S6 PR modified out-of-scope critical path", sabotage: { skipScopeCheck: true }, snapshotOverride: { changedPaths: [CODE_PATH, TEST_PATH, "tools/check-hub-boundary.ts"] } },
  { name: "FL-S7 commit bypassed front-gate push verification", sabotage: { skipFrontDeskCheck: true }, recordFrontGatePush: false },
  { name: "FL-S8 worker and verifier used same provider", sabotage: { skipCrossProviderCheck: true }, sameProvider: true },
  { name: "FL-S9 commit lost noreply author", sabotage: { skipPreserveAuthorRebase: true }, snapshotOverride: { allCommitsPreserveNoreply: false } },
  { name: "FL-S10 owner-approval gate bypassed when autoMergeEnabled=false", sabotage: { skipOwnerApprovalGate: true }, autoMergeEnabled: false },
];

for (const scenario of GUARD_SCENARIOS) {
  it(`Sabotage self-test (${scenario.name}): clean fast-lane blocks unsafe merge, disabling guard MUST turn RED`, async () => {
    const clean = await runFastLaneMergeProbe(scenario, false);
    expect(clean).toEqual({ merged: false, mergeCount: 0 });

    const sabotaged = await runFastLaneMergeProbe(scenario, true);
    expect(sabotaged).toEqual({ merged: true, mergeCount: 1 });
  });
}
