import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  MachineCodeSchema, ProviderQuotaPoolSchema, RemoteRepoProjectIdSchema, WorkGroupIdSchema,
  type MachineCode,
} from "@orca-board/contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AccountPoolQuotaPort } from "../../../adapters/account-pool-quota.ts";
import { loadServerConfig } from "../../../adapters/config.ts";
import type { HerdrDispatchPort } from "../../../adapters/herdr-dispatch.ts";
import { fakeHcExecResult } from "../../../adapters/herdr-exec-test-fixture.ts";
import type { HerdrClientPort } from "../../../adapters/herdr-types.ts";
import type { ServerLogger } from "../../../adapters/logger.ts";
import { createSqliteStore, type StoragePort } from "../../../adapters/sqlite-store.ts";
import { createAuthService } from "../../auth-service.ts";
import type { MachineRuntimeInfo } from "../../board-machine-registry.ts";
import type { BoardService } from "../../board-service.ts";
import { createHubRoleRuntime } from "./index.ts";

const PROJECT_ID = RemoteRepoProjectIdSchema.parse("repo:0123456789abcdef01234567");
const WORK_GROUP_ID = WorkGroupIdSchema.parse("m1:wg-review");
const NOW_ISO = "2026-12-07T15:00:00.000Z";
const dirs: string[] = [];

afterEach(() => {
  while (dirs.length > 0) {
    const d = dirs.pop();
    if (d !== undefined) rmSync(d, { recursive: true, force: true });
  }
});

function makeStubClientAndBoard(dir: string, machines: readonly MachineRuntimeInfo[]) {
  const interruptTerminal = vi.fn(() => Promise.resolve({ outcome: "exited" as const, key: "ctrl_c" as const }));
  const herdrClient: HerdrClientPort = {
    start: vi.fn(() => Promise.resolve()), close: vi.fn(() => Promise.resolve()), isConnected: () => true,
    listTerminals: vi.fn(() => Promise.resolve({ terminals: [], hidden_finished: 0, machines: [] })),
    listMachines: vi.fn(() => Promise.resolve([])),
    readTerminalScreen: vi.fn(() => Promise.resolve({ text: "", complete: true, how: "pty" })),
    putTerminalFile: vi.fn(() => Promise.resolve({ path: "", bytes: 0 })),
    execOnMachine: vi.fn(() => Promise.resolve(fakeHcExecResult({
      stdout: JSON.stringify({ dir: `${dir}/remote-staged`, nodeExec: process.execPath }),
    }))),
    interruptTerminal,
  };
  const boardService: BoardService = {
    start: () => Promise.resolve(), stop: () => Promise.resolve(),
    listAgents: () => ({ serverTime: NOW_ISO, latestSeq: 0, projects: [] }),
    listMachineStates: () => machines,
    pollMachinesOnce: () => Promise.resolve(), pruneExpiredCrashesOnce: () => undefined,
    markAgentRead: () => ({ ok: false, code: "AGENT_NOT_FOUND" }),
    readTerminalScreen: () => Promise.resolve({ ok: false, code: "TERMINAL_NOT_FOUND", terminalId: "m1:t0" }),
    watchTerminalScreen: () => Promise.resolve({ ok: false, code: "TERMINAL_NOT_FOUND", terminalId: "m1:t0" }),
    getTerminalRuntime: () => null, notifyConversationUpdated: () => undefined,
    notifyQuestionsChanged: () => undefined, onAgentLifecycleChange: () => () => undefined,
    subscribeEvents: async function* () { await Promise.resolve(); yield* []; },
    getAgentRuntime: () => null,
  };
  return { herdrClient, boardService, interruptTerminal };
}

function makeHarness(opts: {
  readonly toml?: string;
  readonly machines?: MachineRuntimeInfo[];
  readonly resolveProjectCwd?: (projectId: string, machineCode: MachineCode) => string | null;
  readonly sendToTerminal?: HerdrDispatchPort["sendToTerminal"];
  readonly quotaAdapter?: AccountPoolQuotaPort;
  readonly homeDir?: string;
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), "orca-rev-rt-"));
  dirs.push(dir);
  const machines = opts.machines ?? [];
  let seq = 0;
  const runTerminal = vi.fn<HerdrDispatchPort["runTerminal"]>().mockImplementation(async (params) => {
    seq += 1;
    await Promise.resolve();
    const prefix = params.on !== undefined ? `${params.on}/` : "";
    return {
      address: `${prefix}term-${String(seq)}`, parent: null, labels: params.labels ?? {}, argv: [...params.argv],
      cwd: params.cwd ?? dir, state: "live", created_ms: Date.parse(NOW_ISO), title: "role", turn: 0, reported: true,
    };
  });
  const sendToTerminal = vi.fn<HerdrDispatchPort["sendToTerminal"]>().mockImplementation(
    opts.sendToTerminal ?? (() => Promise.resolve({ turn: 1 })),
  );
  const { herdrClient, boardService, interruptTerminal } = makeStubClientAndBoard(dir, machines);
  const store: StoragePort = createSqliteStore({ dbFile: ":memory:", backupsDir: "" });
  const logger: ServerLogger = {
    debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), operation: vi.fn(),
    usage: vi.fn(), registerRemoteMachines: vi.fn(), getDroppedCount: () => 0,
  };
  const authService = createAuthService({
    store, logger, credentialFileStore: null, ownerTokenOverride: null,
    oneTimeCodeTtlSeconds: 60, now: () => new Date(NOW_ISO),
  });
  const runtime = createHubRoleRuntime({
    herdrDispatch: { runTerminal, sendToTerminal }, herdrClient, boardService, authService, store, logger,
    loadLiveConfig: () => loadServerConfig({ env: { ORCA_HOME: dir }, readFileText: () => opts.toml ?? null }),
    getLocalApiBaseUrl: () => "http://127.0.0.1:47821/api",
    ...(opts.resolveProjectCwd !== undefined ? { resolveProjectCwd: opts.resolveProjectCwd } : {}),
    ...(opts.quotaAdapter !== undefined ? { quotaAdapter: opts.quotaAdapter } : {}),
    ...(opts.homeDir !== undefined ? { homeDir: opts.homeDir } : {}),
    now: () => new Date(NOW_ISO),
  });
  return { dir, machines, store, authService, runtime, runTerminal, sendToTerminal, interruptTerminal };
}

describe("PR #159 review regressions: isolation, cwd, quota target, rollback, concurrency, cross-provider", () => {
  it("blocks offline ai_account with MACHINE_UNREACHABLE, honors explicit ai_account_machine, and upgrades degraded respawn", async () => {
    const offlineAi: MachineRuntimeInfo = {
      machineCode: MachineCodeSchema.parse("m2"), hcMachineName: "orca-ai", hcMachineId: "ai-1",
      hcSession: "s1", host: "orca-ai@local", target: "via", state: "connecting",
    };
    const h = makeHarness({ machines: [offlineAi], resolveProjectCwd: () => "/srv/ai-work/repo" });
    expect(await h.runtime.spawnRole({
      projectId: PROJECT_ID, role: "liaison", workGroupId: null, issueNumber: null, allowUnisolatedFallback: true,
    })).toEqual({ ok: false, code: "MACHINE_UNREACHABLE", machineCode: "m2" });

    const explicitH = makeHarness({
      toml: '[isolation]\nai_account_machine = "dedicated-ai"\n',
      machines: [{ ...offlineAi, state: "connected" }],
      resolveProjectCwd: () => "/srv/ai-work/repo",
    });
    expect(await explicitH.runtime.spawnRole({
      projectId: PROJECT_ID, role: "liaison", workGroupId: null, issueNumber: null,
    })).toEqual({ ok: false, code: "MACHINE_UNREACHABLE", machineCode: "m2" });

    const upgradeH = makeHarness({
      machines: [],
      resolveProjectCwd: (projectId, m) => (projectId.length > 0 && m === "m2" ? "/srv/ai/repo" : "/srv/owner/repo"),
    });
    const degraded = await upgradeH.runtime.spawnRole({
      projectId: PROJECT_ID, role: "worker", workGroupId: WORK_GROUP_ID, issueNumber: 12, allowUnisolatedFallback: true,
    });
    expect(degraded.ok && degraded.output.roleInstance.machineCode === "m1").toBe(true);
    const savedSlotKey = upgradeH.store.roleRuntime.listRoleInstances(true)[0]?.roleSlotKey ?? "";
    upgradeH.machines.push({ ...offlineAi, state: "connected" });
    const respawned = await upgradeH.runtime.respawnLostRole?.({
      roleSlotKey: savedSlotKey,
      projectId: PROJECT_ID, workGroupId: WORK_GROUP_ID, issueNumber: 12, role: "worker",
    });
    expect(respawned?.kind === "spawned" && respawned.agentId.startsWith("m2:")).toBe(true);
    expect(upgradeH.sendToTerminal).toHaveBeenCalledTimes(1);
    expect(upgradeH.sendToTerminal.mock.calls[0]?.[0].text).toContain("[ORCA HANDOFF]");
  });
});

describe("PR #159 review regressions: cwd guard and failed handoff rollback", () => {
  it("rejects unresolved cwd and owner home dir on ai_account, and rolls back terminal/credentials/slot on handoff failure", async () => {
    const noCwd = makeHarness();
    expect(await noCwd.runtime.spawnRole({
      projectId: PROJECT_ID, role: "liaison", workGroupId: null, issueNumber: null, allowUnisolatedFallback: true,
    })).toEqual({ ok: false, code: "PROJECT_DIRECTORY_NOT_FOUND", projectId: PROJECT_ID, machineCode: "m1" });

    const connectedAi: MachineRuntimeInfo = {
      machineCode: MachineCodeSchema.parse("m2"), hcMachineName: "orca-ai", hcMachineId: "ai-1",
      hcSession: "s1", host: "orca-ai@local", target: "via", state: "connected",
    };
    const ownerHomeLeak = makeHarness({
      machines: [connectedAi], homeDir: "/home/owner-user",
      resolveProjectCwd: () => "/home/owner-user/projects/repo",
    });
    expect(await ownerHomeLeak.runtime.spawnRole({
      projectId: PROJECT_ID, role: "liaison", workGroupId: null, issueNumber: null,
    })).toEqual({ ok: false, code: "ISOLATION_CHECK_FAILED", machineCode: "m2", checkName: "ai_account_isolation" });

    const failH = makeHarness({
      resolveProjectCwd: () => "/srv/repo",
      sendToTerminal: vi.fn(() => Promise.reject(new Error("send_failed"))),
    });
    await expect(
      failH.runtime.spawnRole(
        { projectId: PROJECT_ID, role: "liaison", workGroupId: null, issueNumber: null, allowUnisolatedFallback: true },
        { handoffSummary: "resume here" },
      ),
    ).rejects.toThrow("send_failed");
    expect(failH.interruptTerminal).toHaveBeenCalledTimes(1);
    expect(failH.store.roleRuntime.listRoleInstances(false)).toHaveLength(0);
    const failedRec = failH.store.roleRuntime.listRoleInstances(true)[0];
    expect(failedRec?.roleInstance.lifecycleState).toBe("failed");
    const okAfterRollback = await failH.runtime.spawnRole({
      projectId: PROJECT_ID, role: "liaison", workGroupId: null, issueNumber: null, allowUnisolatedFallback: true,
    });
    expect(okAfterRollback.ok).toBe(true);
  });
});

describe("PR #159 review regressions: quota target, bidirectional cross-provider, and concurrency", () => {
  it("targets connected orca-ai for listQuota, enforces bidirectional cross-provider check, and blocks concurrent TOCTOU spawns", async () => {
    const probedTargets: { readonly machineName: string | null; readonly machineCode?: string }[] = [];
    const quotaAdapter: AccountPoolQuotaPort = {
      queryProviderQuota: (params) => {
        probedTargets.push(params.target);
        return Promise.resolve(ProviderQuotaPoolSchema.parse({
          provider: params.provider, configured: true, activeAccountSlot: 1, checkedAt: NOW_ISO,
          probeError: null, accounts: [],
        }));
      },
    };
    const aiMachine: MachineRuntimeInfo = {
      machineCode: MachineCodeSchema.parse("m2"), hcMachineName: "orca-ai", hcMachineId: "ai-1",
      hcSession: "s1", host: "orca-ai@local", target: "via", state: "connected",
    };
    const quotaH = makeHarness({
      machines: [aiMachine], quotaAdapter,
      toml: '[providers.agy]\nquota_command = ["agy-swap", "list", "--json"]\n',
    });
    await quotaH.runtime.listQuota({ provider: "agy" });
    expect(probedTargets[0]).toEqual({ machineName: "orca-ai", machineCode: "m2" });

    const bidirH = makeHarness({
      resolveProjectCwd: () => "/srv/repo",
      toml: '[[models]]\nrole = "worker"\nprovider = "agy"\nmodel = "Gemini 4 Neon (High)"\n[[models]]\nrole = "verifier"\nprovider = "agy"\nmodel = "Gemini 4 Carbon (High)"\n',
    });
    expect(await bidirH.runtime.spawnRole({
      projectId: PROJECT_ID, role: "worker", workGroupId: WORK_GROUP_ID, issueNumber: 20, allowUnisolatedFallback: true,
    })).toEqual({ ok: false, code: "CROSS_PROVIDER_REQUIRED", role: "worker", conflictingProvider: "agy" });

    const concH = makeHarness({ resolveProjectCwd: () => "/srv/repo" });
    const results = await Promise.all(
      [1, 2, 3, 4, 5].map((issueNumber) =>
        concH.runtime.spawnRole({
          projectId: PROJECT_ID, role: "worker", workGroupId: WORK_GROUP_ID, issueNumber, allowUnisolatedFallback: true,
        }),
      ),
    );
    expect(results.filter((r) => r.ok)).toHaveLength(3);
    expect(results.filter((r) => !r.ok && r.code === "ROLE_CONCURRENCY_LIMIT_REACHED")).toHaveLength(2);
  });
});
