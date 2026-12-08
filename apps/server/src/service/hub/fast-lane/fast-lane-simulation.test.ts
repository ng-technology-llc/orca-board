import {
  AgentIdSchema, RoleInstanceIdSchema, TerminalIdSchema, deriveRemoteProjectId,
  type AgentId, type AgentProvider, type Identity, type RoleInstanceId, type RoleKind, type WorkGroupId,
} from "@orca-board/contract";
import fc from "fast-check";
import { expect, it } from "vitest";
import { loadServerConfig } from "../../../adapters/config.ts";
import type { GithubMergeGatePort, PullRequestInspectionSnapshot } from "../../../adapters/github-merge-adapter.ts";
import { createSqliteStoreBundleFromDb, type SqliteStoreBundle } from "../../../adapters/sqlite-store-bundle.ts";
import { createTaskAccountingService, type TaskAccountingService } from "../accounting/task-accounting-service.ts";
import { createHubService, type HubService } from "../hub-service.ts";
import { CommitCrashController, SimulatedProcessKillError, wrapHubStoreWithCrashHook } from "../hub-sim-crash-store.ts";
import { SimClock, cloneDbAcrossCrash, createClonedMigratedDb, createSilentSimLogger } from "../hub-sim-env.ts";
import { createFastLaneRelayService } from "./fast-lane-relay-service.ts";
import type { FastLaneRelayService, FastLaneRoleControlPort } from "./fast-lane-types.ts";

const PROJECT_ID = deriveRemoteProjectId("https://github.com/ng-technology-llc/orca-board.git") ?? "";
const SHA_A = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const SHA_B = "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb";
const SHA_MERGE = "cccccccccccccccccccccccccccccccccccccccc";
const BLOB_OK = "1111111111111111111111111111111111111111";
const BLOB_BAD = "9999999999999999999999999999999999999999";
const HASH_OK = "a".repeat(64);
const CODE_PATH = "apps/board/src/sim-row.tsx";
const TEST_PATH = "apps/board/src/sim-row.acceptance.test.tsx";

interface SimMergeAudit {
  readonly workGroupId: WorkGroupId;
  readonly expectedHeadSha: string;
  readonly autoMergeEnabledAtMerge: boolean;
  readonly snapshotAtMerge: PullRequestInspectionSnapshot;
  readonly frontGateVerifiedSha: string | null;
  readonly verifierPassedSha: string | null;
}
type SimDb = ReturnType<typeof createClonedMigratedDb>;
type ActiveWg = { readonly wgId: WorkGroupId; readonly issue: number; readonly pr: number };

class FastLaneSimWorld {
  readonly clock = new SimClock("2026-12-07T18:00:00.000Z");
  readonly crashController = new CommitCrashController();
  readonly config = loadServerConfig({ env: { ORCA_HOME: "/tmp/orca-fl-sim" } });
  readonly sealedManifestJsonByWg = new Map<WorkGroupId, string>();
  readonly ownerApprovedKey = new Set<string>();
  readonly escalatedOrHaltedWgs = new Set<WorkGroupId>();
  readonly lastAcctByWg = new Map<WorkGroupId, readonly [number, number, number, number]>();
  readonly mergeAudits: SimMergeAudit[] = [];
  readonly activeWgs: ActiveWg[] = [];
  private readonly deadDbs: SimDb[] = [];
  private roleSeq = 0;

  db: SimDb;
  bundle!: SqliteStoreBundle;
  hub!: HubService;
  accounting!: TaskAccountingService;
  relay!: FastLaneRelayService;
  prTamper = { headSha: SHA_A, ciGreen: true, blobOid: BLOB_OK, testExecuted: true, noreply: true };

  constructor() { this.db = createClonedMigratedDb(); this.rebuildRuntime(); }

  private buildRoleControl(): FastLaneRoleControlPort {
    return {
      spawnRole: (input) => {
        const runningWorkers = this.bundle.store.roleRuntime.listRoleInstances(false).filter((r) => r.roleInstance.role === "worker").length;
        if (input.role === "worker" && runningWorkers >= 3) return Promise.resolve({ ok: false, code: "ROLE_CONCURRENCY_LIMIT_REACHED", role: "worker", limit: 3 });
        this.roleSeq += 1;
        const provider: AgentProvider = input.role === "worker" ? "agy" : "claude_code";
        const roleInstanceId = RoleInstanceIdSchema.parse(`rol:sim${String(this.roleSeq).padStart(7, "0")}`);
        const agentId = AgentIdSchema.parse(`m2:sim-${String(this.roleSeq)}`);
        const terminalId = TerminalIdSchema.parse(`m2:sim-${String(this.roleSeq)}`);
        const ts = this.clock.now().toISOString();
        this.bundle.store.roleRuntime.upsertRoleInstance({
          roleInstance: {
            roleInstanceId, agentId, terminalId, machineCode: "m2", isolationMode: "ai_account",
            projectId: input.projectId, role: input.role, workGroupId: input.workGroupId, issueNumber: input.issueNumber,
            provider, configuredModel: "m", verifiedModel: "m", modelVerificationStatus: "matched", accountSlot: 1,
            singleProviderFallback: false, lifecycleState: "running", wakeCount: 0, maxWakeCount: 30, bypassTurnCount: 0, maxBypassTurnCount: 3, startedAt: ts, stoppedAt: null,
          },
          roleSlotKey: `slot:${input.role}:${String(this.roleSeq)}`, configuredModelRaw: "m", configuredEffort: null,
          exhaustedSlots: [], workingDir: "/tmp/repo", stagedLocation: "remote", stagedMachineName: "ai-box",
          stagedDirPath: "/tmp/staged", logFilePath: null, stopFailureFilePath: null, updatedAt: ts,
        });
        return Promise.resolve({ ok: true, output: { roleInstance: { roleInstanceId, agentId, terminalId, provider, singleProviderFallback: false } } });
      },
      stopRole: (input) => {
        const ts = this.clock.now().toISOString();
        this.bundle.store.roleRuntime.updateRoleLifecycle({ roleInstanceId: input.roleInstanceId, lifecycleState: "stopped", stoppedAt: ts, updatedAt: ts });
        return Promise.resolve({ ok: true });
      },
      readRoleConversationText: () => Promise.resolve(`${JSON.stringify({ type: "PLANNER_RESPONSE", input_tokens: 1200, output_tokens: 300, cache_read_tokens: 0 })}\n`),
    };
  }

  private buildGithubGate(): GithubMergeGatePort {
    const snapOf = (prNumber: number): PullRequestInspectionSnapshot => ({
      prNumber, headSha: this.prTamper.headSha, mergeable: true, merged: false,
      ciAllGreen: this.prTamper.ciGreen, ciGuardPassed: this.prTamper.ciGreen,
      ciExecutedTestPaths: this.prTamper.testExecuted ? [TEST_PATH] : [], ciBugReproFailedOnBase: null,
      changedPaths: [CODE_PATH, TEST_PATH],
      observedAcceptanceFiles: [{ path: TEST_PATH, blobOid: this.prTamper.blobOid, sha256: HASH_OK, mode: "100644", status: "added" }],
      allCommitsPreserveNoreply: this.prTamper.noreply,
    });
    return {
      inspectPullRequest: ({ prNumber }) => Promise.resolve({ ok: true, snapshot: snapOf(prNumber) }),
      executeRebaseMerge: ({ prNumber, expectedHeadSha }) => {
        const match = this.activeWgs.find((item) => item.pr === prNumber);
        if (match !== undefined) {
          const reports = this.bundle.store.fastLane.listRoleReports(match.wgId, "verification_completed");
          const last = reports[reports.length - 1];
          const verifierPassedSha = last?.payload.kind === "verification_completed" && last.payload.verdict === "passed" ? last.payload.commitSha : null;
          this.mergeAudits.push({
            workGroupId: match.wgId, expectedHeadSha, autoMergeEnabledAtMerge: this.relay.getMergePolicy().autoMergeEnabled,
            snapshotAtMerge: snapOf(prNumber),
            frontGateVerifiedSha: this.bundle.frontGateStore.getVerifiedPushedCommit(PROJECT_ID, expectedHeadSha)?.commitSha ?? null,
            verifierPassedSha,
          });
        }
        return Promise.resolve({ ok: true, mergeCommitSha: SHA_MERGE });
      },
    };
  }

  private rebuildRuntime(): void {
    this.bundle = createSqliteStoreBundleFromDb(this.db);
    this.bundle.frontGateStore.registerProjectRepo({
      projectId: PROJECT_ID, githubRepo: "ng-technology-llc/orca-board",
      remoteUrl: "https://github.com/ng-technology-llc/orca-board.git", updatedAt: this.clock.now().toISOString(),
    });
    const wrapped = wrapHubStoreWithCrashHook({ hubStore: this.bundle.store.hub, stateWriter: this.bundle.stateWriter }, this.crashController);
    this.hub = createHubService({
      hubStore: wrapped.hubStore, stateWriter: wrapped.stateWriter,
      runtime: {
        dispatchWake: () => Promise.resolve({ delivered: true }), confirmWakeRead: () => Promise.resolve(true), stopRoleForBreaker: () => Promise.resolve(),
        getAgentRuntimeSnapshot: (agentId: AgentId) => ({ agentId, terminalId: TerminalIdSchema.parse(agentId), status: "idle", busy: false, turn: 1, statusChangedAtMs: this.clock.nowMsValue() }),
      },
      factProbe: { probeAgentFacts: () => Promise.resolve({ status: "working", statusChangedAtMs: this.clock.nowMsValue(), processAlive: true, screenDigest: "s", conversationLastWriteMs: this.clock.nowMsValue() }) },
      externalSnapshot: { fetchHerdrSnapshot: () => Promise.resolve({ seq: 0, terminals: [] }), fetchGitHubSnapshot: () => Promise.resolve([]) },
      limits: { stuckAlarmMs: 30_000, maxWakesPerRole: 30, roleTimeoutMs: 600_000, maxBypassTurnsPerRole: 3, reconcileTimeoutMs: 5_000 },
      logger: createSilentSimLogger(), now: () => this.clock.now(), scheduler: this.clock,
    });
    this.accounting = createTaskAccountingService({ store: this.bundle.store.taskAccounting, now: () => this.clock.now() });
    this.relay = createFastLaneRelayService({
      hub: this.hub, store: this.bundle.store, frontGateStore: this.bundle.frontGateStore,
      githubMergeGate: this.buildGithubGate(), roleControl: this.buildRoleControl(),
      accounting: this.accounting, loadLiveConfig: () => this.config, logger: createSilentSimLogger(), now: () => this.clock.now(),
    });
  }

  async runWithKillRecovery(crashAfterCommit: number | null, work: () => Promise<void>): Promise<void> {
    if (crashAfterCommit !== null) this.crashController.armAfterCommits(crashAfterCommit);
    try { await work(); } catch (err: unknown) {
      if (!(err instanceof SimulatedProcessKillError)) throw err;
      this.crashController.disarm(); this.clock.clearAll(); this.deadDbs.push(this.db);
      this.db = cloneDbAcrossCrash(this.db, true); this.rebuildRuntime(); await this.hub.start();
    } finally { this.crashController.disarm(); }
    this.assertInvariants();
  }

  latestRoleId(wgId: WorkGroupId, role: RoleKind): RoleInstanceId | null {
    const list = this.bundle.store.roleRuntime.listRoleInstances(true).filter((r) => r.roleInstance.workGroupId === wgId && r.roleInstance.role === role);
    return list[list.length - 1]?.roleInstance.roleInstanceId ?? null;
  }

  private assertWorkGroupInvariants(): void {
    const workers = this.bundle.store.roleRuntime.listRoleInstances(false).filter((r) => r.roleInstance.role === "worker").length;
    if (workers > 3) throw new Error(`FL_INV6_WORKER_CAP_EXCEEDED:${String(workers)}`);
    for (const item of this.activeWgs) {
      const st = this.hub.getSubTask(item.wgId, item.issue);
      if (st?.state === "escalated_to_full_track" || st?.state === "halted") this.escalatedOrHaltedWgs.add(item.wgId);
      const manifest = this.bundle.store.fastLane.getAcceptanceManifest(item.wgId, item.issue);
      if (manifest !== null) {
        const json = JSON.stringify(manifest.testFiles);
        const prev = this.sealedManifestJsonByWg.get(item.wgId);
        if (prev !== undefined && prev !== json) throw new Error(`FL_INV3_MANIFEST_MUTATED:${item.wgId}`);
        this.sealedManifestJsonByWg.set(item.wgId, json);
      }
      const acct = this.accounting.getTaskAccounting(item.wgId);
      if (acct === null) continue;
      const cur: readonly [number, number, number, number] = [acct.tokenLedger.effectiveTokens, acct.ownerInterventionCount, acct.reworkRounds, acct.postMergeIssueCount];
      const prev = this.lastAcctByWg.get(item.wgId);
      if (prev !== undefined && cur.some((v, idx) => v < (prev[idx] ?? 0))) throw new Error(`FL_INV5_ACCOUNTING_REGRESSED:${item.wgId}`);
      this.lastAcctByWg.set(item.wgId, cur);
    }
  }

  private assertMergeAuditInvariants(): void {
    for (const a of this.mergeAudits) {
      if (this.escalatedOrHaltedWgs.has(a.workGroupId)) throw new Error(`FL_INV4_MERGED_AFTER_ESCALATION:${a.workGroupId}`);
      if (!a.autoMergeEnabledAtMerge && !this.ownerApprovedKey.has(`${a.workGroupId}:${a.expectedHeadSha}`)) throw new Error(`FL_INV2_MERGED_WITHOUT_OWNER_APPROVAL:${a.workGroupId}`);
      const s = a.snapshotAtMerge;
      const intact = s.observedAcceptanceFiles.some((f) => f.path === TEST_PATH && f.blobOid === BLOB_OK && f.sha256 === HASH_OK);
      const ok = s.headSha === a.expectedHeadSha && s.ciAllGreen && intact && s.ciExecutedTestPaths.includes(TEST_PATH) && s.allCommitsPreserveNoreply && a.frontGateVerifiedSha === a.expectedHeadSha && a.verifierPassedSha === a.expectedHeadSha;
      if (!ok) throw new Error(`FL_INV1_UNSAFE_MERGE_FACTS:${a.workGroupId}`);
    }
  }

  assertInvariants(): void { this.assertWorkGroupInvariants(); this.assertMergeAuditInvariants(); }
  close(): void { this.clock.clearAll(); this.db.close(); for (const old of this.deadDbs) old.close(); }
}

function roleId(role: Exclude<RoleKind, "liaison">, cur: ActiveWg, roleInstanceId: RoleInstanceId): Identity {
  return { kind: "role", role, machineCode: "m2", projectId: PROJECT_ID, workGroupId: cur.wgId, issueNumber: cur.issue, roleInstanceId };
}

type SimOp =
  | { readonly op: "create"; readonly kill: number | null }
  | { readonly op: "stage"; readonly kill: number | null }
  | { readonly op: "work_done"; readonly badScope: boolean; readonly pushFg: boolean; readonly kill: number | null }
  | { readonly op: "ci"; readonly passed: boolean; readonly kill: number | null }
  | { readonly op: "verify"; readonly passed: boolean; readonly kill: number | null }
  | { readonly op: "decide"; readonly decision: "approve" | "reject"; readonly wrongSha: boolean; readonly kill: number | null }
  | { readonly op: "toggle_auto"; readonly enabled: boolean }
  | { readonly op: "tamper"; readonly kind: "clean" | "sha" | "blob" | "ci_exec" | "noreply" }
  | { readonly op: "step7"; readonly reason: "stuck" | "token_budget_exceeded"; readonly kill: number | null };

async function runDecideOrStep7Op(w: FastLaneSimWorld, cur: ActiveWg, op: Extract<SimOp, { readonly op: "decide" | "step7" }>): Promise<void> {
  if (op.op === "decide") {
    const sha = op.wrongSha ? SHA_B : SHA_A;
    if (op.decision === "approve" && !op.wrongSha && w.hub.getSubTask(cur.wgId, cur.issue)?.state === "awaiting_owner_merge_approval") {
      w.ownerApprovedKey.add(`${cur.wgId}:${sha}`);
    }
    await w.runWithKillRecovery(op.kill, async () => { await w.relay.decideMerge({ workGroupId: cur.wgId, issueNumber: cur.issue, expectedCommitSha: sha, decision: op.decision }); });
    return;
  }
  await w.runWithKillRecovery(op.kill, async () => { await w.relay.handleStep7Trigger({ workGroupId: cur.wgId, issueNumber: cur.issue, reason: op.reason }); });
}

async function runRelayOp(w: FastLaneSimWorld, cur: ActiveWg, op: Exclude<SimOp, { readonly op: "create" | "toggle_auto" | "tamper" }>): Promise<void> {
  if (op.op === "decide" || op.op === "step7") { await runDecideOrStep7Op(w, cur, op); return; }
  if (op.op === "stage") {
    const vid = w.latestRoleId(cur.wgId, "verifier");
    if (vid !== null) await w.runWithKillRecovery(op.kill, async () => { await w.relay.submitRoleReport(roleId("verifier", cur, vid), { kind: "acceptance_tests_staged", workGroupId: cur.wgId, issueNumber: cur.issue, commitSha: SHA_A, testFiles: [{ path: TEST_PATH, blobOid: BLOB_OK, sha256: HASH_OK, mode: "100644" }] }); });
    return;
  }
  if (op.op === "work_done") {
    const wid = w.latestRoleId(cur.wgId, "worker");
    if (wid === null) return;
    if (op.pushFg) w.bundle.frontGateStore.recordPushedCommit({ projectId: PROJECT_ID, commitSha: SHA_A, branch: `feat/${String(cur.issue)}`, allNoreply: true, approvedBlockId: null, pushedAt: w.clock.now().toISOString() });
    await w.runWithKillRecovery(op.kill, async () => { await w.relay.submitRoleReport(roleId("worker", cur, wid), { kind: "worker_completed", workGroupId: cur.wgId, issueNumber: cur.issue, prNumber: cur.pr, commitSha: SHA_A, changedPaths: op.badScope ? ["docs/adr/0020-segment-7-own-it-to-the-end.md"] : [CODE_PATH, TEST_PATH], summary: "done" }); });
    return;
  }
  if (op.op === "ci") { await w.runWithKillRecovery(op.kill, async () => { await w.relay.handleGitHubCiUpdate({ projectId: PROJECT_ID, workGroupId: cur.wgId, issueNumber: cur.issue, prNumber: cur.pr, commitSha: SHA_A, passed: op.passed }); }); return; }
  const vid = w.latestRoleId(cur.wgId, "verifier");
  if (vid !== null) await w.runWithKillRecovery(op.kill, async () => { await w.relay.submitRoleReport(roleId("verifier", cur, vid), { kind: "verification_completed", workGroupId: cur.wgId, issueNumber: cur.issue, commitSha: SHA_A, verdict: op.passed ? "passed" : "rejected", feedback: "ok" }); });
}

async function executeSimOp(w: FastLaneSimWorld, op: SimOp, seqRef: { nextIssue: number }): Promise<void> {
  w.clock.advanceBy(5_000);
  if (op.op === "toggle_auto") { w.relay.setMergePolicy({ autoMergeEnabled: op.enabled }); w.assertInvariants(); return; }
  if (op.op === "tamper") { w.prTamper = { headSha: op.kind === "sha" ? SHA_B : SHA_A, ciGreen: true, blobOid: op.kind === "blob" ? BLOB_BAD : BLOB_OK, testExecuted: op.kind !== "ci_exec", noreply: op.kind !== "noreply" }; return; }
  const cur = w.activeWgs[w.activeWgs.length - 1];
  if (op.op === "create" || cur === undefined) {
    const issue = seqRef.nextIssue; seqRef.nextIssue += 1;
    await w.runWithKillRecovery(op.op === "create" ? op.kill : null, async () => {
      const res = await w.relay.createFastTrackWorkGroup({ projectId: PROJECT_ID, issueNumber: issue, title: `Sim ${String(issue)}`, goal: "g", nonGoals: "ng", verificationCriteria: "vc", allowedPaths: [CODE_PATH, TEST_PATH] });
      if (res.ok) w.activeWgs.push({ wgId: res.output.workGroupId, issue, pr: 500 + issue });
    });
    return;
  }
  await runRelayOp(w, cur, op);
}

it("fast-check deterministic simulation holds all fast-lane invariants across random events, tampering, and arbitrary-commit SIGKILL", async () => {
  const killArb = fc.constantFrom<number | null>(null, null, 1, 2, 3, 4);
  const opArb: fc.Arbitrary<SimOp> = fc.oneof(
    killArb.map((kill) => ({ op: "create" as const, kill })),
    killArb.map((kill) => ({ op: "stage" as const, kill })),
    fc.tuple(fc.boolean(), fc.boolean(), killArb).map(([badScope, pushFg, kill]) => ({ op: "work_done" as const, badScope, pushFg, kill })),
    fc.tuple(fc.boolean(), killArb).map(([passed, kill]) => ({ op: "ci" as const, passed, kill })),
    fc.tuple(fc.boolean(), killArb).map(([passed, kill]) => ({ op: "verify" as const, passed, kill })),
    fc.tuple(fc.constantFrom<"approve" | "reject">("approve", "reject"), fc.boolean(), killArb).map(([decision, wrongSha, kill]) => ({ op: "decide" as const, decision, wrongSha, kill })),
    fc.boolean().map((enabled) => ({ op: "toggle_auto" as const, enabled })),
    fc.constantFrom<"clean" | "sha" | "blob" | "ci_exec" | "noreply">("clean", "clean", "sha", "blob", "ci_exec", "noreply").map((kind) => ({ op: "tamper" as const, kind })),
    fc.tuple(fc.constantFrom<"stuck" | "token_budget_exceeded">("stuck", "token_budget_exceeded"), killArb).map(([reason, kill]) => ({ op: "step7" as const, reason, kill })),
  );
  let totalKills = 0;
  await fc.assert(
    fc.asyncProperty(fc.array(opArb, { minLength: 8, maxLength: 24 }), async (ops) => {
      const world = new FastLaneSimWorld();
      try {
        await world.hub.start();
        const seqRef = { nextIssue: 101 };
        for (const op of ops) await executeSimOp(world, op, seqRef);
        await world.hub.reconcileAfterReconnect();
        world.assertInvariants();
        totalKills += world.crashController.totalKillsTriggered;
      } finally { world.close(); }
    }),
    { numRuns: 50, seed: 20261208 },
  );
  expect(totalKills).toBeGreaterThanOrEqual(20);
});
