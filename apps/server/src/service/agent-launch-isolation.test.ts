import { expect, it } from "vitest";
import type { Segment6BoardEvent } from "@orca-board/contract";
import type { HerdrDispatchPort } from "../adapters/herdr-dispatch.ts";
import { fakeHcExecResult } from "../adapters/herdr-exec-test-fixture.ts";
import type { HerdrClientPort, HerdrRunParams, HerdrTerminal } from "../adapters/herdr-types.ts";
import { createNoopLogger } from "../adapters/logger.ts";
import { createSqliteStore } from "../adapters/sqlite-store.ts";
import { createAgentLaunchService } from "./agent-launch-service.ts";
import { createAuthService } from "./auth-service.ts";
import type { MachineRuntimeInfo } from "./board-machine-registry.ts";
import type { BoardService } from "./board-service.ts";
import type { IsolationService } from "./isolation/isolation-types.ts";

function emptyBoardStream(): AsyncGenerator<Segment6BoardEvent, void, void> {
  return (async function* () {
    const empty: readonly Segment6BoardEvent[] = [];
    for (const ev of empty) yield ev;
    await Promise.resolve();
  })();
}

function makeHerdrStubs(runCalls: HerdrRunParams[]): {
  readonly herdrClient: HerdrClientPort;
  readonly herdrDispatch: HerdrDispatchPort;
} {
  const herdrClient: HerdrClientPort = {
    start: () => Promise.resolve(),
    listTerminals: () => Promise.resolve({ terminals: [], hidden_finished: 0, machines: [] }),
    listMachines: () => Promise.resolve([]),
    execOnMachine: () =>
      Promise.resolve(fakeHcExecResult({
        ms: 3,
        stdout: JSON.stringify({
          dir: "/tmp/ai-hook-dir", hookPath: "/tmp/ai-hook-dir/permission-hook.mts",
          settingsPath: "/tmp/ai-hook-dir/claude-settings.json", credPath: "/tmp/ai-hook-dir/hook-credential.json",
        }),
      })),
    isConnected: () => true,
    close: () => Promise.resolve(),
  };
  const herdrDispatch: HerdrDispatchPort = {
    sendToTerminal: () => Promise.reject(new Error("unused")),
    runTerminal: (runParams) => {
      runCalls.push(runParams);
      const term: HerdrTerminal = {
        address: runParams.on !== undefined ? `${runParams.on}/t5` : "t5",
        name: runParams.name ?? null, parent: null, labels: { ...(runParams.labels ?? {}) }, argv: [...runParams.argv],
        cwd: runParams.cwd ?? "/home/orca-ai", state: "live", created_ms: Date.now(), title: "", turn: 0,
        reported: false, status: null, foreground: null,
      };
      return Promise.resolve(term);
    },
  };
  return { herdrClient, herdrDispatch };
}

function makeFixture(params: {
  readonly machines: readonly MachineRuntimeInfo[];
  readonly isolationService: IsolationService;
}) {
  const store = createSqliteStore({ dbFile: ":memory:", backupsDir: "" });
  const logger = createNoopLogger();
  const authService = createAuthService({
    store, logger, credentialFileStore: null, ownerTokenOverride: null, oneTimeCodeTtlSeconds: 60,
  });
  const runCalls: HerdrRunParams[] = [];
  const { herdrClient, herdrDispatch } = makeHerdrStubs(runCalls);
  const boardService: BoardService = {
    start: () => Promise.resolve(), stop: () => Promise.resolve(),
    listAgents: () => ({ serverTime: new Date().toISOString(), latestSeq: 0, projects: [] }),
    markAgentRead: () => ({ ok: false, code: "AGENT_NOT_FOUND" }),
    subscribeEvents: () => emptyBoardStream(),
    listMachineStates: () => params.machines,
    pollMachinesOnce: () => Promise.resolve(), pruneExpiredCrashesOnce: () => undefined,
    getAgentRuntime: () => null, getTerminalRuntime: () => null, notifyConversationUpdated: () => undefined,
    onAgentLifecycleChange: () => () => undefined,
    readTerminalScreen: (terminalId) => Promise.resolve({ ok: false, code: "TERMINAL_NOT_FOUND", terminalId }),
    watchTerminalScreen: (terminalId) => Promise.resolve({ ok: false, code: "TERMINAL_NOT_FOUND", terminalId }),
  };
  const service = createAgentLaunchService({
    authService, boardService, herdrClient, herdrDispatch, store, logger,
    isolationService: params.isolationService,
    getLocalApiBaseUrl: () => "http://127.0.0.1:47821/api",
    remoteExecTimeoutSeconds: 10,
  });
  return { service, store, runCalls };
}

function makeFakeIsolationService(resolveTarget: IsolationService["resolveLaunchTarget"]): IsolationService {
  const status = {
    serverTime: "2026-12-07T15:30:00.000Z", state: "isolated" as const,
    aiAccountInstalled: true, selfCheckPassed: true, bannerRed: false,
    machineCode: "m2", machineLabel: "orca-ai", checkedAt: "2026-12-07T15:30:00.000Z",
    failedCheckName: null, checks: [],
  };
  return {
    getStatus: () => status,
    runStartupCheck: () => Promise.resolve(status),
    runManualCheck: () => Promise.resolve({ ok: true, output: status }),
    checkAiAccountMachine: () => Promise.resolve({ ok: true }),
    classifyMachineAccountKind: ({ machineCode }) => (machineCode === "m2" ? "ai_account" : "owner_account"),
    resolveLaunchTarget: resolveTarget,
  };
}

it("launches claude on local AI account with loopback hook URL and telemetry disabled", async () => {
  const f = makeFixture({
    machines: [{
      machineCode: "m2", hcMachineId: "ai1", hcSession: "", hcMachineName: "orca-ai",
      host: "localhost", target: "via:sudo -n -u orca-ai env -i sh -c", state: "connected",
    }],
    isolationService: makeFakeIsolationService(() =>
      Promise.resolve({
        ok: true, machineCode: "m2", hcMachineName: "orca-ai",
        accountKind: "ai_account", isolationMode: "ai_account", isLocalAiAccount: true,
      }),
    ),
  });
  const res = await f.service.launchAgent({ provider: "claude_code", args: ["--continue"], isWorkerRole: false });
  expect(res).toMatchObject({
    ok: true,
    output: { agentId: "m2:t5", machineCode: "m2", hookInstalled: true, isolationMode: "ai_account" },
  });
  const call = f.runCalls[0];
  expect(call?.on).toBe("orca-ai");
  expect(call?.labels?.["orca.isolation"]).toBe("ai_account");
  expect(call?.env?.["DISABLE_TELEMETRY"]).toBe("1");
  expect(call?.env?.["DISABLE_ERROR_REPORTING"]).toBe("1");
  expect(call?.env?.["CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC"]).toBe("1");
  expect(call?.env?.["DISABLE_FEEDBACK_COMMAND"]).toBe("1");
  expect(call?.env?.["DO_NOT_TRACK"]).toBe("1");
  f.service.close();
  f.store.close();
});

it("refuses launch when isolation self-check fails", async () => {
  const f = makeFixture({
    machines: [],
    isolationService: makeFakeIsolationService(() =>
      Promise.resolve({
        ok: false, code: "ISOLATION_CHECK_FAILED", machineCode: "m2", checkName: "owner_loopback_port_blocked",
      }),
    ),
  });
  expect(await f.service.launchAgent({ provider: "agy", args: [], isWorkerRole: false })).toEqual({
    ok: false, code: "ISOLATION_CHECK_FAILED", machineCode: "m2", checkName: "owner_loopback_port_blocked",
  });
  expect(f.runCalls).toHaveLength(0);
  f.service.close();
  f.store.close();
});

it("requires explicit fallback confirmation when AI account is absent and disables agy telemetry", async () => {
  const f = makeFixture({
    machines: [],
    isolationService: makeFakeIsolationService(({ allowUnisolatedFallback }) =>
      Promise.resolve(
        allowUnisolatedFallback
          ? { ok: true, machineCode: "m1", hcMachineName: null, accountKind: "owner_account", isolationMode: "owner_account_degraded", isLocalAiAccount: false }
          : { ok: false, code: "OWNER_ACCOUNT_DEGRADED_REQUIRED", machineCode: "m1" },
      ),
    ),
  });
  expect(await f.service.launchAgent({ provider: "agy", args: [], isWorkerRole: false })).toEqual({
    ok: false, code: "OWNER_ACCOUNT_DEGRADED_REQUIRED", machineCode: "m1",
  });
  const okFallback = await f.service.launchAgent({
    provider: "agy", args: [], isWorkerRole: false, allowUnisolatedFallback: true,
  });
  expect(okFallback).toMatchObject({ ok: true, output: { machineCode: "m1", isolationMode: "owner_account_degraded" } });
  expect(f.runCalls[0]?.labels?.["orca.isolation"]).toBe("owner_account_degraded");
  expect(f.runCalls[0]?.env?.["AGY_DISABLE_TELEMETRY"]).toBe("1");
  expect(f.runCalls[0]?.env?.["GEMINI_TELEMETRY_ENABLED"]).toBe("false");
  expect(f.runCalls[0]?.env?.["DO_NOT_TRACK"]).toBe("1");
  f.service.close();
  f.store.close();
});
