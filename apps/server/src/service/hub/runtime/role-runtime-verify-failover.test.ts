import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ProviderQuotaPoolSchema, RemoteRepoProjectIdSchema, WorkGroupIdSchema,
  type AgentId,
} from "@orca-board/contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AccountPoolQuotaPort } from "../../../adapters/account-pool-quota.ts";
import { loadServerConfig } from "../../../adapters/config.ts";
import type { HerdrDispatchPort } from "../../../adapters/herdr-dispatch.ts";
import { fakeHcExecResult } from "../../../adapters/herdr-exec-test-fixture.ts";
import type { HerdrClientPort, HerdrTerminal } from "../../../adapters/herdr-types.ts";
import type { ServerLogger } from "../../../adapters/logger.ts";
import { createSqliteStore, type StoragePort } from "../../../adapters/sqlite-store.ts";
import { createAuthService } from "../../auth-service.ts";
import type { BoardService } from "../../board-service.ts";
import { createHubRoleRuntime, type RoleTranscriptSourcePort } from "./index.ts";

const PROJECT_ID = RemoteRepoProjectIdSchema.parse("repo:0123456789abcdef01234567");
const WORK_GROUP_ID = WorkGroupIdSchema.parse("m1:wg-110");
const NOW_ISO = "2026-12-07T15:00:00.000Z";
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d !== undefined) rmSync(d, { recursive: true, force: true });
  }
});

function makeLogger(): ServerLogger {
  return {
    debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(),
    operation: vi.fn(), usage: vi.fn(),
    registerRemoteMachines: vi.fn(), getDroppedCount: () => 0,
  };
}

function makeFakeBoardService(store: StoragePort, cwd: string): BoardService {
  return {
    start: () => Promise.resolve(),
    stop: () => Promise.resolve(),
    listAgents: () => ({ serverTime: NOW_ISO, latestSeq: 0, projects: [] }),
    listMachineStates: () => [],
    pollMachinesOnce: () => Promise.resolve(),
    pruneExpiredCrashesOnce: () => undefined,
    markAgentRead: () => ({ ok: false, code: "AGENT_NOT_FOUND" }),
    readTerminalScreen: () => Promise.resolve({ ok: false, code: "TERMINAL_NOT_FOUND", terminalId: "m1:t0" }),
    watchTerminalScreen: () => Promise.resolve({ ok: false, code: "TERMINAL_NOT_FOUND", terminalId: "m1:t0" }),
    getTerminalRuntime: () => null,
    notifyConversationUpdated: () => undefined,
    notifyQuestionsChanged: () => undefined,
    onAgentLifecycleChange: () => () => undefined,
    subscribeEvents: async function* () {
      await Promise.resolve();
      yield* [];
    },
    getAgentRuntime: (agentId: AgentId) => {
      const rec = store.roleRuntime.getRoleInstanceByAgentId(agentId);
      if (rec === null) return null;
      const addr = rec.roleInstance.terminalId.slice(3);
      return {
        summary: {
          id: agentId, terminalId: rec.roleInstance.terminalId, machineCode: rec.roleInstance.machineCode,
          machineLabel: null, projectId: rec.roleInstance.projectId, name: rec.roleInstance.role,
          parentTerminalId: null, roleLabel: null, groupLabel: null,
          provider: rec.roleInstance.provider, status: "idle", waitingKind: null,
          statusSince: NOW_ISO, activity: null, turnSeq: 1,
        },
        project: { kind: "remote_repo", id: rec.roleInstance.projectId, machineCode: null, name: "orca-board" },
        hcAddress: addr,
        machineInfo: { machineCode: rec.roleInstance.machineCode, hcMachineName: null, machineConnected: true },
        terminal: {
          address: addr, parent: null, labels: {}, argv: [], cwd, state: "live",
          created_ms: Date.parse(NOW_ISO), title: "role", turn: 1, reported: true,
        },
      };
    },
  };
}

function createFailoverHarness(
  transcriptsByAgent: Map<AgentId, string>,
  quotaAdapter: AccountPoolQuotaPort,
  customToml?: string,
) {
  const dir = mkdtempSync(join(tmpdir(), "orca-role-failover-"));
  tempDirs.push(dir);
  let termSeq = 0;
  const runTerminal = vi.fn<HerdrDispatchPort["runTerminal"]>().mockImplementation((params) => {
    termSeq += 1;
    const terminal: HerdrTerminal = {
      address: `term-${String(termSeq)}`, parent: null, labels: params.labels ?? {}, argv: [...params.argv],
      cwd: params.cwd ?? dir, state: "live", created_ms: Date.parse(NOW_ISO), title: "role", turn: 0, reported: true,
    };
    return Promise.resolve(terminal);
  });
  const sendToTerminal = vi.fn<HerdrDispatchPort["sendToTerminal"]>().mockResolvedValue({ turn: 1 });
  const herdrClient: HerdrClientPort = {
    start: vi.fn(() => Promise.resolve()),
    close: vi.fn(() => Promise.resolve()),
    isConnected: () => true,
    listTerminals: vi.fn(() => Promise.resolve({ terminals: [], hidden_finished: 0, machines: [] })),
    listMachines: vi.fn(() => Promise.resolve([])),
    readTerminalScreen: vi.fn(() => Promise.resolve({ text: "", complete: true, how: "pty" })),
    putTerminalFile: vi.fn(() => Promise.resolve({ path: "", bytes: 0 })),
    execOnMachine: vi.fn(() => Promise.resolve(fakeHcExecResult())),
    interruptTerminal: vi.fn(() => Promise.resolve({ outcome: "exited", key: "ctrl_c" })),
  };
  const store = createSqliteStore({ dbFile: ":memory:", backupsDir: "" });
  const logger = makeLogger();
  const authService = createAuthService({
    store, logger, credentialFileStore: null, ownerTokenOverride: null,
    oneTimeCodeTtlSeconds: 60, now: () => new Date(NOW_ISO),
  });
  const toml =
    customToml ??
    [
      "[providers.agy]",
      'launch_command = ["agy-swap", "run", "{slot}", "--no-failover", "--"]',
      'quota_command = ["agy-swap", "list", "--json"]',
      '[[models]]\nrole = "worker"\nprovider = "agy"\nmodel = "Gemini 4 Neon (High)"',
    ].join("\n");
  const transcriptSource: RoleTranscriptSourcePort = {
    readTranscriptText: (req) => Promise.resolve(transcriptsByAgent.get(req.agentId) ?? null),
  };
  const runtime = createHubRoleRuntime({
    herdrDispatch: { runTerminal, sendToTerminal }, herdrClient,
    boardService: makeFakeBoardService(store, dir), authService, store, logger,
    loadLiveConfig: () => loadServerConfig({ env: { ORCA_HOME: dir }, readFileText: () => toml }),
    getLocalApiBaseUrl: () => "http://127.0.0.1:47821/api",
    resolveProjectCwd: () => dir,
    quotaAdapter, transcriptSource, homeDir: "/home/alice", now: () => new Date(NOW_ISO),
  });
  return { dir, store, runtime, runTerminal, sendToTerminal };
}

function makeAgyQuotaAdapter(): AccountPoolQuotaPort {
  return {
    queryProviderQuota: ({ provider, blacklistedSlots }) =>
      Promise.resolve(
        ProviderQuotaPoolSchema.parse({
          provider, configured: true, activeAccountSlot: 13, checkedAt: NOW_ISO, probeError: null,
          accounts: [
            {
              provider, accountSlot: 13, active: true, disabled: false, quarantined: false,
              blacklistedForFallback: blacklistedSlots.has(13), usageStatus: "ok",
              windows: [{ pool: "agy_gemini", window: "five_hour", usedPercent: 10, resetsAt: null }],
              limitedPools: [], usableAt: null, usageAgeSeconds: 5,
            },
            {
              provider, accountSlot: 14, active: false, disabled: false, quarantined: false,
              blacklistedForFallback: blacklistedSlots.has(14), usageStatus: "ok",
              windows: [{ pool: "agy_gemini", window: "five_hour", usedPercent: 30, resetsAt: null }],
              limitedPools: [], usableAt: null, usageAgeSeconds: 5,
            },
          ],
        }),
      ),
  };
}

describe("HubRoleRuntime first-turn model verification and quota handoff", () => {
  it("blacklists accounts that silently fall back to weaker models and restarts on the next healthy slot", async () => {
    const transcripts = new Map<AgentId, string>();
    const h = createFailoverHarness(transcripts, makeAgyQuotaAdapter());
    const spawned = await h.runtime.spawnRole({
      projectId: PROJECT_ID, role: "worker", workGroupId: WORK_GROUP_ID, issueNumber: 110, allowUnisolatedFallback: true,
    });
    if (!spawned.ok) throw new Error("spawn failed");
    expect(spawned.output.roleInstance.accountSlot).toBe(13);

    transcripts.set(
      spawned.output.roleInstance.agentId,
      JSON.stringify({ type: "PLANNER_RESPONSE", model: "gemini-4-neon-low", content: "fallback reply" }),
    );
    const verified = await h.runtime.verifyRoleModelAfterFirstTurn(spawned.output.roleInstance.roleInstanceId);
    expect(verified.status).toBe("mismatched_restarted");
    expect(verified.blacklistedSlot).toBe(13);
    expect(verified.replacementRoleInstance?.accountSlot).toBe(14);
    expect(
      h.store.roleRuntime.listBlacklistedAccountSlots({ provider: "agy", scopeKey: `wg:${WORK_GROUP_ID}` }),
    ).toEqual([13]);

    if (verified.replacementRoleInstance === null) throw new Error("expected replacement");
    transcripts.set(
      verified.replacementRoleInstance.agentId,
      JSON.stringify({ type: "PLANNER_RESPONSE", model: "gemini-4-neon-high", content: "real model reply" }),
    );
    const verifiedSecond = await h.runtime.verifyRoleModelAfterFirstTurn(verified.replacementRoleInstance.roleInstanceId);
    expect(verifiedSecond.status).toBe("matched");
    expect(verifiedSecond.actualModel).toBe("gemini-4-neon-high");
  });

  it("detects agy log quota exhaustion, fails over to another slot with handoff summary, and confirms wakeId", async () => {
    const transcripts = new Map<AgentId, string>();
    const h = createFailoverHarness(transcripts, makeAgyQuotaAdapter());
    const spawned = await h.runtime.spawnRole({
      projectId: PROJECT_ID, role: "worker", workGroupId: WORK_GROUP_ID, issueNumber: 110, allowUnisolatedFallback: true,
    });
    if (!spawned.ok) throw new Error("spawn failed");
    const first = spawned.output.roleInstance;
    const stored = h.store.roleRuntime.getRoleInstance(first.roleInstanceId);
    if (stored === null || stored.logFilePath === null) throw new Error("expected agy log path");
    writeFileSync(stored.logFilePath, "ERROR agent executor error: Individual quota reached. Resets in 3h\n", "utf8");
    transcripts.set(
      first.agentId,
      [
        JSON.stringify({ type: "USER_INPUT", content: "<USER_REQUEST>[wake:wake:1234abcd] Implement task</USER_REQUEST>" }),
        JSON.stringify({ type: "PLANNER_RESPONSE", model: "gemini-4-neon-high", content: "Finished step 1" }),
      ].join("\n"),
    );

    expect(await h.runtime.confirmWakeRead({ agentId: first.agentId, wakeId: "wake:1234abcd" })).toBe(true);
    expect(await h.runtime.detectRoleQuotaExhaustedSignal(first.roleInstanceId)).toBe(true);

    const failover = await h.runtime.handleRoleQuotaExhausted(first.roleInstanceId, {
      planSummary: "Implement role runtime", progressNote: "Step 1 done",
    });
    expect(failover.status).toBe("restarted");
    expect(failover.replacementRoleInstance?.accountSlot).toBe(14);
    expect(failover.handoffSummary).toContain("Finished step 1");
    expect(h.sendToTerminal).toHaveBeenCalledTimes(1);
    expect(h.sendToTerminal.mock.calls[0]?.[0].text).toContain("[ORCA HANDOFF]");
  });
});

describe("HubRoleRuntime failover stop conditions", () => {
  it("stops instead of restarting in-place when quota pool or {slot} template is absent", async () => {
    const noPoolTranscripts = new Map<AgentId, string>();
    const noPoolH = createFailoverHarness(
      noPoolTranscripts,
      makeAgyQuotaAdapter(),
      '[[models]]\nrole = "worker"\nprovider = "agy"\nmodel = "Gemini 4 Neon (High)"\n',
    );
    const single = await noPoolH.runtime.spawnRole({
      projectId: PROJECT_ID, role: "worker", workGroupId: WORK_GROUP_ID, issueNumber: 110, allowUnisolatedFallback: true,
    });
    if (!single.ok) throw new Error("spawn failed");
    noPoolTranscripts.set(single.output.roleInstance.agentId, JSON.stringify({ type: "PLANNER_RESPONSE", model: "gemini-4-neon-low", content: "bad" }));
    const exhaustedNoPool = await noPoolH.runtime.verifyRoleModelAfterFirstTurn(single.output.roleInstance.roleInstanceId);
    expect(exhaustedNoPool.status).toBe("mismatched_exhausted");
    expect(noPoolH.runTerminal).toHaveBeenCalledTimes(1);
    expect(noPoolH.store.hub.listHubAlerts().some((a) => a.kind === "model_verification_mismatch")).toBe(true);

    const noSlotH = createFailoverHarness(
      new Map<AgentId, string>(),
      makeAgyQuotaAdapter(),
      '[providers.agy]\nlaunch_command = ["agy"]\nquota_command = ["agy-swap", "list", "--json"]\n[[models]]\nrole = "worker"\nprovider = "agy"\nmodel = "Gemini 4 Neon (High)"\n',
    );
    const noSlotSpawned = await noSlotH.runtime.spawnRole({
      projectId: PROJECT_ID, role: "worker", workGroupId: WORK_GROUP_ID, issueNumber: 111, allowUnisolatedFallback: true,
    });
    if (!noSlotSpawned.ok) throw new Error("spawn failed");
    const noSlotFailover = await noSlotH.runtime.handleRoleQuotaExhausted(noSlotSpawned.output.roleInstance.roleInstanceId);
    expect(noSlotFailover.status).toBe("exhausted");
    expect(noSlotH.runTerminal).toHaveBeenCalledTimes(1);
  });
});

describe("HubRoleRuntime multi-round quota failover and probe errors", () => {
  it("refreshes quota, accumulates exhausted slots without ping-pong, and halts on probe errors", async () => {
    const refreshCalls: boolean[] = [];
    let forceProbeError = false;
    const baseAdapter = makeAgyQuotaAdapter();
    const multiAdapter: AccountPoolQuotaPort = {
      queryProviderQuota: (params) => {
        refreshCalls.push(params.refresh === true);
        if (forceProbeError) {
          return Promise.resolve(ProviderQuotaPoolSchema.parse({
            provider: params.provider, configured: true, activeAccountSlot: null, checkedAt: NOW_ISO,
            probeError: "command_failed", accounts: [],
          }));
        }
        return baseAdapter.queryProviderQuota(params);
      },
    };
    const multiH = createFailoverHarness(new Map<AgentId, string>(), multiAdapter);
    const s1 = await multiH.runtime.spawnRole({
      projectId: PROJECT_ID, role: "worker", workGroupId: WORK_GROUP_ID, issueNumber: 112, allowUnisolatedFallback: true,
    });
    if (!s1.ok) throw new Error("spawn failed");
    const f1 = await multiH.runtime.handleRoleQuotaExhausted(s1.output.roleInstance.roleInstanceId);
    expect(f1.status).toBe("restarted");
    expect(f1.replacementRoleInstance?.accountSlot).toBe(14);
    expect(refreshCalls.at(-1)).toBe(true);

    if (f1.replacementRoleInstance === null) throw new Error("expected slot 14");
    const f2 = await multiH.runtime.handleRoleQuotaExhausted(f1.replacementRoleInstance.roleInstanceId);
    expect(f2.status).toBe("exhausted");
    expect(multiH.runTerminal).toHaveBeenCalledTimes(2);

    forceProbeError = true;
    const sProbe = await multiH.runtime.spawnRole({
      projectId: PROJECT_ID, role: "worker", workGroupId: WORK_GROUP_ID, issueNumber: 113, allowUnisolatedFallback: true,
    });
    expect(sProbe).toEqual({ ok: false, code: "QUOTA_POOL_EXHAUSTED", provider: "agy" });
  });
});
