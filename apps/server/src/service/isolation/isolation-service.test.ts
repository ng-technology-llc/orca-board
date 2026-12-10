import { ISOLATION_CHECK_NAMES, type IsolationCheckItem, type Segment6BoardEvent } from "@orca-board/contract";
import { expect, it } from "vitest";
import type { z } from "zod";
import { createHerdrClient } from "../../adapters/herdr-client.ts";
import type { HerdrConnection } from "../../adapters/herdr-connection.ts";
import { fakeHcExecResult, fakeHcExecWireResult } from "../../adapters/herdr-exec-test-fixture.ts";
import type { HerdrClientPort, RemoteExecParams } from "../../adapters/herdr-types.ts";
import { createNoopLogger } from "../../adapters/logger.ts";
import type { MachineRuntimeInfo } from "../board-machine-registry.ts";
import type { BoardService } from "../board-service.ts";
import { createIsolationService } from "./isolation-service.ts";
import { classifyMachineAccountKind, isLocalAiAccountMachine } from "./machine-classifier.ts";
import {
  collectHostPrivateProbeTargets,
  discoverOwnerAndX11AbstractSockets,
  inspectPublicTmpHygiene,
  parseProcNetUnixAbstractSockets,
} from "./owner-host-inspector.ts";

function emptyBoardStream(): AsyncGenerator<Segment6BoardEvent, void, void> {
  return (async function* () {
    const empty: readonly Segment6BoardEvent[] = [];
    for (const ev of empty) yield ev;
    await Promise.resolve();
  })();
}

function makeAllPassRemoteChecks(
  overrides?: Partial<Record<string, { status: "pass" | "fail" | "warn"; code: string }>>,
): IsolationCheckItem[] {
  return ISOLATION_CHECK_NAMES.filter((name) => name !== "public_tmp_hygiene").map((name) => {
    const ov = overrides?.[name];
    return { name, status: ov?.status ?? "pass", code: ov?.code ?? "ok" };
  });
}

function makeBoardServiceStub(machines: readonly MachineRuntimeInfo[]): BoardService {
  return {
    start: () => Promise.resolve(), stop: () => Promise.resolve(),
    listAgents: () => ({ serverTime: new Date().toISOString(), latestSeq: 0, projects: [] }),
    markAgentRead: () => ({ ok: false, code: "AGENT_NOT_FOUND" }),
    subscribeEvents: () => emptyBoardStream(),
    listMachineStates: () => machines,
    pollMachinesOnce: () => Promise.resolve(), pruneExpiredCrashesOnce: () => undefined,
    getAgentRuntime: () => null, getTerminalRuntime: () => null, notifyConversationUpdated: () => undefined,
    onAgentLifecycleChange: () => () => undefined,
    readTerminalScreen: (terminalId) => Promise.resolve({ ok: false, code: "TERMINAL_NOT_FOUND", terminalId }),
    watchTerminalScreen: (terminalId) => Promise.resolve({ ok: false, code: "TERMINAL_NOT_FOUND", terminalId }),
  };
}

function makeHerdrStub(
  handler: (params: RemoteExecParams) => Promise<{ code: number; stdout: string; timedOut?: boolean }>,
): HerdrClientPort {
  return {
    start: () => Promise.resolve(),
    listTerminals: () => Promise.resolve({ terminals: [], hidden_finished: 0, machines: [] }),
    listMachines: () => Promise.resolve([]),
    execOnMachine: async (params) => {
      const res = await handler(params);
      return fakeHcExecResult({ code: res.code, stdout: res.stdout, timedOut: res.timedOut === true, ms: 4 });
    },
    isConnected: () => true,
    close: () => Promise.resolve(),
  };
}

const LOCAL_AI_MACHINE: MachineRuntimeInfo = {
  machineCode: "m2", hcMachineName: "orca-ai", hcMachineId: "mc-ai-1", hcSession: "default",
  host: "workstation", target: "via:sudo -n -u orca-ai env -i sh -c", state: "connected",
};

const CLEAN_HOST_DEPS = {
  readTextFile: () => "Num RefCount Protocol Flags Type St Inode Path\n",
  readDirNames: () => [],
  getNetworkInterfaces: () => ({}),
  getOwnerUid: () => 1000,
};

it("classifies AI accounts consistently with configured name, hints, and local sudo via", () => {
  expect(classifyMachineAccountKind({ machineCode: "m1", hcMachineName: null, host: null })).toBe("owner_account");
  expect(classifyMachineAccountKind({ machineCode: "m2", hcMachineName: "orca-ai", host: "box" })).toBe("ai_account");
  expect(classifyMachineAccountKind({ machineCode: "m3", hcMachineName: "custom-box", host: "box" }, "custom-box")).toBe("ai_account");
  expect(classifyMachineAccountKind({ machineCode: "m4", hcMachineName: "other-mac", host: "other" })).toBe("owner_account");
  expect(isLocalAiAccountMachine(LOCAL_AI_MACHINE, "workstation")).toBe(true);
  expect(isLocalAiAccountMachine({ target: "via:ssh remote sudo -n -u orca-ai sh -c", host: "remote" }, "workstation")).toBe(false);
});

it("parses /proc/net/unix abstract sockets, filters owner/X11 sockets, and detects exposed /tmp entries", () => {
  const procNetUnix = [
    "Num       RefCount Protocol Flags    Type St Inode Path",
    "00000000: 00000002 00000000 00010000 0001 01 1001 @/tmp/.X11-unix/X0",
    "00000000: 00000002 00000000 00010000 0001 01 2002 @owner-secret-ipc",
    "00000000: 00000002 00000000 00010000 0001 01 3003 @system-other-ipc",
    "00000000: 00000002 00000000 00010000 0001 01 4004 /run/dbus/system_bus_socket",
  ].join("\n");
  expect(parseProcNetUnixAbstractSockets(procNetUnix)).toHaveLength(3);
  const sockets = discoverOwnerAndX11AbstractSockets({
    readTextFile: (p) => (p === "/proc/net/unix" ? procNetUnix : null),
    readDirNames: (dir) => (dir === "/proc" ? ["123", "456"] : dir === "/proc/123/fd" ? ["3"] : dir === "/proc/456/fd" ? ["4"] : null),
    readLinkTarget: (p) => (p === "/proc/123/fd/3" ? "socket:[2002]" : "socket:[3003]"),
    statModeAndUid: (p) => ({ mode: 0o555, uid: p === "/proc/123" ? 1000 : 0 }),
    getOwnerUid: () => 1000,
  });
  expect(sockets).toEqual({
    ok: true,
    sockets: [
      { name: "@/tmp/.X11-unix/X0", kind: "stream" },
      { name: "@owner-secret-ipc", kind: "stream" },
    ],
  });
  expect(inspectPublicTmpHygiene({ readDirNames: (d) => (d === "/tmp" ? ["orca-hook-private"] : []), statModeAndUid: () => ({ mode: 0o700, uid: 1000 }), getOwnerUid: () => 1000 }).ok).toBe(true);
  const exposed = inspectPublicTmpHygiene({ readDirNames: (d) => (d === "/tmp" ? ["orca-leaked"] : []), statModeAndUid: () => ({ mode: 0o644, uid: 1000 }), getOwnerUid: () => 1000 });
  expect(exposed).toEqual({ ok: false, code: "exposed_public_tmp_entries", exposedCount: 1 });
});

it("skips vanished /tmp/orca-* ENOENT entries while failing closed on non-ENOENT stat errors", () => {
  const enoentRace = inspectPublicTmpHygiene({
    readDirNames: (d) => (d === "/tmp" ? ["orca-vanished-entry-that-does-not-exist-97"] : []),
    getOwnerUid: () => 1000,
  });
  expect(enoentRace).toEqual({ ok: true, code: "no_exposed_orca_tmp", exposedCount: 0 });

  const eaccesFailure = inspectPublicTmpHygiene({
    readDirNames: (d) => (d === "/tmp" ? ["orca-unreadable"] : []),
    statEntryOutcome: () => ({ kind: "error", code: "EACCES" }),
    getOwnerUid: () => 1000,
  });
  expect(eaccesFailure).toEqual({ ok: false, code: "public_tmp_stat_failed", exposedCount: 0 });
});

it("filters collectHostPrivateProbeTargets to private/CGNAT/link-local IPv4 and avoids backendPort", () => {
  const cgnatIp = [64 + 36, 64, 12, 34].join(".");
  const targets = collectHostPrivateProbeTargets(
    47821,
    {
      getNetworkInterfaces: () => ({
        eth0: [
          { address: "203.0.113.42", netmask: "255.255.255.0", family: "IPv4", mac: "00:00:00:00:00:00", internal: false, cidr: "203.0.113.42/24" },
          { address: "192.168.10.5", netmask: "255.255.255.0", family: "IPv4", mac: "00:00:00:00:00:00", internal: false, cidr: "192.168.10.5/24" },
        ],
        wg0: [
          { address: cgnatIp, netmask: "255.192.0.0", family: "IPv4", mac: "00:00:00:00:00:00", internal: false, cidr: `${cgnatIp}/10` },
        ],
      }),
    },
    49999,
  );
  expect(targets.some((t) => t.host === "203.0.113.42")).toBe(false);
  expect(targets).toContainEqual({ host: "192.168.10.5", port: 49999 });
  expect(targets).toContainEqual({ host: cgnatIp, port: 49999 });
  expect(targets.some((t) => t.port === 47821)).toBe(false);
});

it("passes startup self-check when all 12 required probes pass and closes ephemeral loopback server", async () => {
  let closed = false;
  let capturedStdin = "";
  const svc = createIsolationService({
    boardService: makeBoardServiceStub([LOCAL_AI_MACHINE]),
    herdrClient: makeHerdrStub((params) => {
      capturedStdin = Buffer.from(params.inputBase64 ?? "", "base64").toString("utf8");
      return Promise.resolve({ code: 0, stdout: JSON.stringify({ aiUid: 1001, checks: makeAllPassRemoteChecks() }) });
    }),
    logger: createNoopLogger(), homeDir: "/srv/fake-owner",
    privateGitleaksConfigPath: "/srv/fake-owner/.config/orca-board/gitleaks-private.toml",
    getBackendPort: () => 47821, remoteExecTimeoutSeconds: 5,
    openLoopbackProbeServer: () => Promise.resolve({ host: "127.0.0.1", port: 49999, close: () => { closed = true; return Promise.resolve(); } }),
    hostInspectorDeps: CLEAN_HOST_DEPS,
  });
  const status = await svc.runStartupCheck();
  expect(status.state).toBe("isolated");
  expect(status.aiAccountInstalled).toBe(true);
  expect(status.selfCheckPassed).toBe(true);
  expect(status.bannerRed).toBe(false);
  expect(closed).toBe(true);
  expect(capturedStdin).toContain('"ownerLoopbackPort":49999');
  expect(await svc.checkAiAccountMachine({ machineCode: "m2", hcMachineName: "orca-ai" })).toEqual({ ok: true });
});

it("judges isolated when the probe report arrives base64-encoded, exactly as real herdr-core machine.exec returns stdout", async () => {
  const report = JSON.stringify({ aiUid: 1001, checks: makeAllPassRemoteChecks() });
  // Byte-for-byte the wire shape hc 0.1.23 `hc exec --json` prints: stdout/stderr are base64, decoded inside HerdrClient.
  const herdrClient = createHerdrClient({
    bin: "fake-hc", reconnectInitialMs: 50, reconnectMaxMs: 200, heartbeatTimeoutMs: 10_000, logger: createNoopLogger(),
    openConnection: (): HerdrConnection => ({
      call<T>(...[, , schema]: [string, Record<string, unknown>, z.ZodType<T>]): Promise<T> {
        return Promise.resolve(schema.parse(fakeHcExecWireResult({ stdout: report, ms: 56 })));
      },
      isClosed: () => false, close: () => Promise.resolve(),
    }),
  });
  try {
    const svc = createIsolationService({
      boardService: makeBoardServiceStub([LOCAL_AI_MACHINE]), herdrClient, logger: createNoopLogger(),
      homeDir: "/srv/fake-owner", privateGitleaksConfigPath: "/srv/fake-owner/.config/orca-board/gitleaks-private.toml",
      getBackendPort: () => 47821, remoteExecTimeoutSeconds: 5, hostInspectorDeps: CLEAN_HOST_DEPS,
      openLoopbackProbeServer: () => Promise.resolve({ host: "127.0.0.1", port: 49997, close: () => Promise.resolve() }),
    });
    const status = await svc.runStartupCheck();
    expect(status.checks.filter((c) => c.status !== "pass")).toEqual([]);
    expect(status.state).toBe("isolated");
    expect(status.selfCheckPassed).toBe(true);
    expect(status.bannerRed).toBe(false);
  } finally {
    await herdrClient.close();
  }
});

it("fails closed and turns banner red when any ADR 0018 check fails", async () => {
  const svc = createIsolationService({
    boardService: makeBoardServiceStub([LOCAL_AI_MACHINE]),
    herdrClient: makeHerdrStub(() =>
      Promise.resolve({
        code: 0,
        stdout: JSON.stringify({
          aiUid: 1001,
          checks: makeAllPassRemoteChecks({ abstract_unix_sockets_safe: { status: "fail", code: "x11_unauth_open" } }),
        }),
      }),
    ),
    logger: createNoopLogger(), homeDir: "/srv/fake-owner",
    privateGitleaksConfigPath: "/srv/fake-owner/.config/orca-board/gitleaks-private.toml",
    getBackendPort: () => 47821, remoteExecTimeoutSeconds: 5,
    openLoopbackProbeServer: () => Promise.resolve({ host: "127.0.0.1", port: 49998, close: () => Promise.resolve() }),
    hostInspectorDeps: CLEAN_HOST_DEPS,
  });
  expect(await svc.resolveLaunchTarget({ allowUnisolatedFallback: false })).toEqual({
    ok: false, code: "ISOLATION_CHECK_FAILED", machineCode: "m2", checkName: "abstract_unix_sockets_safe",
  });
  expect(
    await svc.resolveLaunchTarget({ requestedMachine: "m1", allowUnisolatedFallback: true }),
  ).toEqual({
    ok: false, code: "ISOLATION_CHECK_FAILED", machineCode: "m2", checkName: "abstract_unix_sockets_safe",
  });
  expect(svc.getStatus().bannerRed).toBe(true);
  expect(svc.getStatus().state).toBe("unisolated_check_failed");
});

it("blocks offline configured or registered AI account with MACHINE_UNREACHABLE even when --on m1 and allowUnisolatedFallback are passed", async () => {
  const configuredOffline = createIsolationService({
    boardService: makeBoardServiceStub([]),
    herdrClient: makeHerdrStub(() => Promise.resolve({ code: 0, stdout: "{}" })),
    logger: createNoopLogger(), homeDir: "/srv/fake-owner",
    privateGitleaksConfigPath: "/srv/fake-owner/.config/orca-board/gitleaks-private.toml",
    getBackendPort: () => 47821, remoteExecTimeoutSeconds: 5,
    configuredAiMachine: "orca-ai",
  });
  expect(await configuredOffline.resolveLaunchTarget({ allowUnisolatedFallback: true })).toEqual({
    ok: false, code: "MACHINE_UNREACHABLE", machineCode: "m2",
  });
  expect(
    await configuredOffline.resolveLaunchTarget({ requestedMachine: "m1", allowUnisolatedFallback: true }),
  ).toEqual({
    ok: false, code: "MACHINE_UNREACHABLE", machineCode: "m2",
  });

  const registeredOffline = createIsolationService({
    boardService: makeBoardServiceStub([]),
    herdrClient: makeHerdrStub(() => Promise.resolve({ code: 0, stdout: "{}" })),
    logger: createNoopLogger(), homeDir: "/srv/fake-owner",
    privateGitleaksConfigPath: "/srv/fake-owner/.config/orca-board/gitleaks-private.toml",
    getBackendPort: () => 47821, remoteExecTimeoutSeconds: 5,
    listRegisteredMachines: () => [{ machineCode: "m3", lastHcName: "orca-ai-box" }],
  });
  expect(
    await registeredOffline.resolveLaunchTarget({ requestedMachine: "m1", allowUnisolatedFallback: true }),
  ).toEqual({
    ok: false, code: "MACHINE_UNREACHABLE", machineCode: "m3",
  });
});

it("marks unisolated red banner and requires explicit fallback confirmation when AI account is absent", async () => {
  const svc = createIsolationService({
    boardService: makeBoardServiceStub([]),
    herdrClient: makeHerdrStub(() => Promise.resolve({ code: 0, stdout: "{}" })),
    logger: createNoopLogger(), homeDir: "/srv/fake-owner",
    privateGitleaksConfigPath: "/srv/fake-owner/.config/orca-board/gitleaks-private.toml",
    getBackendPort: () => 47821, remoteExecTimeoutSeconds: 5,
  });
  const startup = await svc.runStartupCheck();
  expect(startup.state).toBe("unisolated_not_configured");
  expect(startup.bannerRed).toBe(true);
  expect(await svc.resolveLaunchTarget({ allowUnisolatedFallback: false })).toEqual({
    ok: false, code: "OWNER_ACCOUNT_DEGRADED_REQUIRED", machineCode: "m1",
  });
  expect(await svc.resolveLaunchTarget({ allowUnisolatedFallback: true })).toEqual({
    ok: true, machineCode: "m1", hcMachineName: null,
    accountKind: "owner_account", isolationMode: "owner_account_degraded", isLocalAiAccount: false,
  });
});

it("sets isRemoteHost=true in probe spec for remote SSH AI machines while keeping false for local sudo AI machines", async () => {
  const capturedSpecs: string[] = [];
  const remoteAiMachine: MachineRuntimeInfo = {
    machineCode: "m3", hcMachineName: "orca-ai-remote", hcMachineId: "mc-ai-remote", hcSession: "default",
    host: "box2", target: "via:sh -c 'exec ssh -o BatchMode=yes box2 ...' _", state: "connected",
  };
  const svc = createIsolationService({
    boardService: makeBoardServiceStub([LOCAL_AI_MACHINE, remoteAiMachine]),
    herdrClient: makeHerdrStub((exec) => {
      capturedSpecs.push(Buffer.from(exec.inputBase64 ?? "", "base64").toString("utf8"));
      return Promise.resolve({ code: 0, stdout: JSON.stringify({ aiUid: 1500, checks: makeAllPassRemoteChecks() }) });
    }),
    logger: createNoopLogger(), homeDir: "/srv/fake-owner", localHostname: "workstation",
    privateGitleaksConfigPath: "/srv/fake-owner/.config/orca-board/gitleaks-private.toml",
    getBackendPort: () => 47821, remoteExecTimeoutSeconds: 5, hostInspectorDeps: CLEAN_HOST_DEPS,
    openLoopbackProbeServer: () => Promise.resolve({ host: "127.0.0.1", port: 51234, close: () => Promise.resolve() }),
  });
  await svc.runManualCheck("m2");
  await svc.runManualCheck("m3");
  expect(capturedSpecs[0]).toContain('"isRemoteHost":false');
  expect(capturedSpecs[1]).toContain('"isRemoteHost":true');
});
