import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MachineCodeSchema, RemoteRepoProjectIdSchema, WorkGroupIdSchema,
  type AgentId,
} from "@orca-board/contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AccountPoolQuotaPort } from "../../../adapters/account-pool-quota.ts";
import { loadServerConfig, type ServerConfig } from "../../../adapters/config.ts";
import type { HerdrDispatchPort } from "../../../adapters/herdr-dispatch.ts";
import { fakeHcExecResult } from "../../../adapters/herdr-exec-test-fixture.ts";
import type { HerdrClientPort, HerdrTerminal } from "../../../adapters/herdr-types.ts";
import type { ServerLogger } from "../../../adapters/logger.ts";
import { createSqliteStore, type StoragePort } from "../../../adapters/sqlite-store.ts";
import { createAuthService } from "../../auth-service.ts";
import type { MachineRuntimeInfo } from "../../board-machine-registry.ts";
import type { BoardService } from "../../board-service.ts";
import { createHubRoleRuntime, type IsolationCheckerPort, type SpawnRoleResult } from "./index.ts";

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

function makeNoopLogger(): ServerLogger {
  return {
    debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(),
    operation: vi.fn(), usage: vi.fn(),
    registerRemoteMachines: vi.fn(), getDroppedCount: () => 0,
  };
}

function makeBoardStub(store: StoragePort, machines: readonly MachineRuntimeInfo[], dir: string): BoardService {
  return {
    start: () => Promise.resolve(),
    stop: () => Promise.resolve(),
    listAgents: () => ({ serverTime: NOW_ISO, latestSeq: 0, projects: [] }),
    listMachineStates: () => machines,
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
      const addr = rec.stagedMachineName !== null ? `${rec.stagedMachineName}/term-1` : "term-1";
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
        machineInfo: { machineCode: rec.roleInstance.machineCode, hcMachineName: rec.stagedMachineName, machineConnected: true },
        terminal: {
          address: addr, parent: null, labels: {}, argv: [], cwd: dir, state: "live",
          created_ms: Date.parse(NOW_ISO), title: "role", turn: 1, reported: true,
        },
      };
    },
  };
}

function assertSpawnOk(res: SpawnRoleResult): Extract<SpawnRoleResult, { readonly ok: true }> {
  if (!res.ok) throw new Error(`Expected spawn ok, got ${res.code}`);
  return res;
}

function buildTestHarness(opts: {
  readonly toml?: string;
  readonly machines?: readonly MachineRuntimeInfo[];
  readonly isolationChecker?: IsolationCheckerPort;
  readonly quotaAdapter?: AccountPoolQuotaPort;
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), "orca-role-rt-"));
  tempDirs.push(dir);
  let currentToml = opts.toml ?? "";
  let termSeq = 0;
  const runTerminal = vi.fn<HerdrDispatchPort["runTerminal"]>().mockImplementation((params) => {
    termSeq += 1;
    const prefix = params.on !== undefined ? `${params.on}/` : "";
    const terminal: HerdrTerminal = {
      address: `${prefix}term-${String(termSeq)}`, parent: null, labels: params.labels ?? {}, argv: [...params.argv],
      cwd: params.cwd ?? dir, state: "live", created_ms: Date.parse(NOW_ISO), title: params.name ?? "role", turn: 0, reported: true,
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
    execOnMachine: vi.fn(() => Promise.resolve(fakeHcExecResult({
      stdout: JSON.stringify({ dir: `${dir}/remote-staged`, nodeExec: process.execPath }),
    }))),
    interruptTerminal: vi.fn(() => Promise.resolve({ outcome: "exited", key: "ctrl_c" })),
  };
  const store = createSqliteStore({ dbFile: ":memory:", backupsDir: "" });
  const logger = makeNoopLogger();
  const authService = createAuthService({
    store, logger, credentialFileStore: null, ownerTokenOverride: null,
    oneTimeCodeTtlSeconds: 60, now: () => new Date(NOW_ISO),
  });
  const loadLiveConfig = (): ServerConfig =>
    loadServerConfig({ env: { ORCA_HOME: dir }, readFileText: () => (currentToml.length > 0 ? currentToml : null) });
  const runtime = createHubRoleRuntime({
    herdrDispatch: { runTerminal, sendToTerminal }, herdrClient,
    boardService: makeBoardStub(store, opts.machines ?? [], dir), authService, store, logger, loadLiveConfig,
    getLocalApiBaseUrl: () => "http://127.0.0.1:47821/api",
    resolveProjectCwd: () => dir,
    ...(opts.isolationChecker !== undefined ? { isolationChecker: opts.isolationChecker } : {}),
    ...(opts.quotaAdapter !== undefined ? { quotaAdapter: opts.quotaAdapter } : {}),
    now: () => new Date(NOW_ISO),
  });
  return {
    dir, store, authService, runtime, runTerminal, sendToTerminal,
    setToml: (next: string): void => { currentToml = next; },
  };
}

describe("HubRoleRuntime isolation and fallback rules", () => {
  it("blocks unconfirmed owner_account spawns and marks confirmed degraded roles", async () => {
    const localH = buildTestHarness();
    const blocked = await localH.runtime.spawnRole({
      projectId: PROJECT_ID, role: "liaison", workGroupId: null, issueNumber: null,
    });
    expect(blocked).toEqual({ ok: false, code: "OWNER_ACCOUNT_DEGRADED_REQUIRED", machineCode: "m1" });

    const degraded = assertSpawnOk(await localH.runtime.spawnRole({
      projectId: PROJECT_ID, role: "liaison", workGroupId: null, issueNumber: null,
      allowUnisolatedFallback: true,
    }));
    expect(degraded.output.roleInstance.isolationMode).toBe("owner_account_degraded");
    expect(localH.runTerminal.mock.calls[0]?.[0].labels?.["orca.isolation"]).toBe("owner_account_degraded");
    expect(localH.store.hub.listHubAlerts().some((a) => a.kind === "ai_account_unisolated")).toBe(true);
  });

  it("auto-selects healthy ai_account machine and blocks when isolation self-check fails", async () => {
    const aiMachine: MachineRuntimeInfo = {
      machineCode: MachineCodeSchema.parse("m2"), hcMachineName: "orca-ai", hcMachineId: "ai-1",
      hcSession: "s1", host: "orca-ai@local", target: "via", state: "connected",
    };
    const isolatedH = buildTestHarness({
      machines: [aiMachine],
      isolationChecker: { checkAiAccountMachine: () => Promise.resolve({ ok: true }) },
    });
    const isolated = assertSpawnOk(await isolatedH.runtime.spawnRole({
      projectId: PROJECT_ID, role: "liaison", workGroupId: null, issueNumber: null,
    }));
    expect(isolated.output.roleInstance.isolationMode).toBe("ai_account");
    expect(isolated.output.roleInstance.machineCode).toBe("m2");

    const failedCheckH = buildTestHarness({
      machines: [aiMachine],
      isolationChecker: { checkAiAccountMachine: () => Promise.resolve({ ok: false, failedCheckName: "nftables_loopback" }) },
    });
    const denied = await failedCheckH.runtime.spawnRole({
      projectId: PROJECT_ID, role: "liaison", workGroupId: null, issueNumber: null,
    });
    expect(denied).toEqual({
      ok: false, code: "ISOLATION_CHECK_FAILED", machineCode: "m2", checkName: "nftables_loopback",
    });
    const explicitOwnerBypass = await failedCheckH.runtime.spawnRole({
      projectId: PROJECT_ID, role: "liaison", workGroupId: null, issueNumber: null,
      machineCode: MachineCodeSchema.parse("m1"), allowUnisolatedFallback: true,
    });
    expect(explicitOwnerBypass).toEqual({
      ok: false, code: "ISOLATION_CHECK_FAILED", machineCode: "m2", checkName: "nftables_loopback",
    });

    const offlineAiH = buildTestHarness({
      machines: [{ ...aiMachine, state: "unreachable" }],
    });
    const offlineExplicitOwner = await offlineAiH.runtime.spawnRole({
      projectId: PROJECT_ID, role: "liaison", workGroupId: null, issueNumber: null,
      machineCode: MachineCodeSchema.parse("m1"), allowUnisolatedFallback: true,
    });
    expect(offlineExplicitOwner).toEqual({
      ok: false, code: "MACHINE_UNREACHABLE", machineCode: "m2",
    });
  });
});

describe("HubRoleRuntime capability, cross-provider, concurrency, and live model table", () => {
  it("blocks missing capabilities, enforces cross-provider checks, and allows single-provider fallback with alert", async () => {
    const badCap = buildTestHarness({ toml: '[[models]]\nrole = "worker"\nprovider = "codex"\nmodel = "codex-1"\n' });
    expect(
      await badCap.runtime.spawnRole({
        projectId: PROJECT_ID, role: "worker", workGroupId: WORK_GROUP_ID, issueNumber: 110, allowUnisolatedFallback: true,
      }),
    ).toEqual({ ok: false, code: "PROVIDER_CAPABILITY_MISSING", provider: "codex", role: "worker", missingCapability: "role_agent_file" });

    const twoProviders = buildTestHarness({
      toml: '[[models]]\nrole = "worker"\nprovider = "agy"\nmodel = "Gemini 4 Neon (High)"\n[[models]]\nrole = "verifier"\nprovider = "agy"\nmodel = "Gemini 4 Carbon (High)"\n',
    });
    expect(
      await twoProviders.runtime.spawnRole({
        projectId: PROJECT_ID, role: "verifier", workGroupId: WORK_GROUP_ID, issueNumber: 110, allowUnisolatedFallback: true,
      }),
    ).toEqual({ ok: false, code: "CROSS_PROVIDER_REQUIRED", role: "verifier", conflictingProvider: "agy" });

    const singleProvider = buildTestHarness({
      toml: '[providers.claude_code]\nenabled = false\n[[models]]\nrole = "worker"\nprovider = "agy"\nmodel = "Gemini 4 Neon (High)"\n[[models]]\nrole = "verifier"\nprovider = "agy"\nmodel = "Gemini 4 Carbon (High)"\n',
    });
    const fallbackOk = assertSpawnOk(await singleProvider.runtime.spawnRole({
      projectId: PROJECT_ID, role: "verifier", workGroupId: WORK_GROUP_ID, issueNumber: 110, allowUnisolatedFallback: true,
    }));
    expect(fallbackOk.output.roleInstance.singleProviderFallback).toBe(true);
    expect(singleProvider.store.hub.listHubAlerts().some((a) => a.kind === "single_provider_fallback")).toBe(true);
  });

  it("enforces worker default limit of 3, releases slots on stop, and reads live model table edits", async () => {
    const h = buildTestHarness();
    const first = assertSpawnOk(await h.runtime.spawnRole({
      projectId: PROJECT_ID, role: "worker", workGroupId: WORK_GROUP_ID, issueNumber: 101, allowUnisolatedFallback: true,
    }));
    expect(first.output.slotUsage).toEqual({ active: 1, limit: 3 });
    assertSpawnOk(await h.runtime.spawnRole({
      projectId: PROJECT_ID, role: "worker", workGroupId: WORK_GROUP_ID, issueNumber: 102, allowUnisolatedFallback: true,
    }));
    assertSpawnOk(await h.runtime.spawnRole({
      projectId: PROJECT_ID, role: "worker", workGroupId: WORK_GROUP_ID, issueNumber: 103, allowUnisolatedFallback: true,
    }));
    expect(
      await h.runtime.spawnRole({
        projectId: PROJECT_ID, role: "worker", workGroupId: WORK_GROUP_ID, issueNumber: 104, allowUnisolatedFallback: true,
      }),
    ).toEqual({ ok: false, code: "ROLE_CONCURRENCY_LIMIT_REACHED", role: "worker", limit: 3 });

    const stopped = await h.runtime.stopRole({
      roleInstanceId: first.output.roleInstance.roleInstanceId, reason: "owner_requested",
    });
    expect(stopped).toMatchObject({ ok: true, output: { releasedSlot: true, credentialRevoked: true } });

    h.setToml('[[models]]\nrole = "liaison"\nprovider = "agy"\nmodel = "Gemini 4 Carbon (High)"\n');
    const liaison = assertSpawnOk(await h.runtime.spawnRole({
      projectId: PROJECT_ID, role: "liaison", workGroupId: null, issueNumber: null, allowUnisolatedFallback: true,
    }));
    expect(liaison.output.roleInstance.provider).toBe("agy");
    expect(liaison.output.roleInstance.configuredModel).toBe("gemini-4-carbon-high");
  });
});
