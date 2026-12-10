import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createConnection } from "node:net";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import {
  CONTRACT_VERSION,
  CONTRACT_VERSION_HEADER,
  IsolationStatusOutputSchema,
  LaunchAgentOutputSchema,
  parseJson,
} from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import type { HerdrDispatchPort } from "./adapters/herdr-dispatch.ts";
import { fakeHcExecResult } from "./adapters/herdr-exec-test-fixture.ts";
import type {
  HerdrClientPort,
  HerdrMachineView,
  HerdrRunParams,
  RemoteExecParams,
} from "./adapters/herdr-types.ts";
import { startServer, type RunningServer } from "./index.ts";

const tempDirs: string[] = [];
const runningServers: RunningServer[] = [];

afterEach(async () => {
  while (runningServers.length > 0) {
    const srv = runningServers.pop();
    if (srv !== undefined) await srv.stop();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function buildProbeReportJson(overrides?: { readonly loopbackReachable?: boolean }): string {
  const checks = [
    { name: "owner_home_inaccessible", status: "pass", code: "blocked" },
    { name: "owner_github_credentials_inaccessible", status: "pass", code: "blocked" },
    { name: "owner_private_words_inaccessible", status: "pass", code: "blocked" },
    { name: "owner_herdr_socket_inaccessible", status: "pass", code: "blocked" },
    { name: "owner_ssh_agent_inaccessible", status: "pass", code: "blocked" },
    { name: "backend_proc_env_inaccessible", status: "pass", code: "blocked" },
    { name: "sudo_denied", status: "pass", code: "denied" },
    {
      name: "owner_loopback_port_blocked",
      status: overrides?.loopbackReachable === true ? "fail" : "pass",
      code: overrides?.loopbackReachable === true ? "loopback_probe_reachable" : "blocked",
    },
    { name: "lan_and_private_network_blocked", status: "pass", code: "blocked" },
    { name: "abstract_unix_sockets_safe", status: "pass", code: "none_accessible" },
    { name: "ai_account_no_write_credentials", status: "pass", code: "clean" },
    { name: "linger_active", status: "pass", code: "active" },
  ];
  return JSON.stringify({ aiUid: 1099, checks });
}

function createMockHerdr(params: {
  readonly machines: readonly HerdrMachineView[];
  readonly onExec: (execParams: RemoteExecParams) => { readonly code: number; readonly stdout: string };
  readonly onRunTerminal?: (runParams: HerdrRunParams) => void;
}): { readonly client: HerdrClientPort; readonly dispatch: HerdrDispatchPort } {
  const client: HerdrClientPort = {
    start: async (handlers) => {
      await handlers.onSnapshot({ source: "initial", seq: 1, terminals: [], machines: params.machines });
    },
    listTerminals: () => Promise.resolve({ terminals: [], hidden_finished: 0, machines: [...params.machines] }),
    listMachines: () => Promise.resolve([...params.machines]),
    execOnMachine: (execParams) => {
      const res = params.onExec(execParams);
      return Promise.resolve(fakeHcExecResult({ code: res.code, stdout: res.stdout, ms: 5 }));
    },
    isConnected: () => true,
    close: () => Promise.resolve(),
  };
  const dispatch: HerdrDispatchPort = {
    runTerminal: (runParams) => {
      params.onRunTerminal?.(runParams);
      return Promise.resolve({
        address: runParams.on !== undefined ? `${runParams.on}:t99` : "t99",
        parent: null,
        labels: { ...(runParams.labels ?? {}) },
        argv: [...runParams.argv],
        cwd: runParams.cwd ?? "/home/orca-ai",
        state: "live",
        created_ms: Date.now(),
        title: "",
        turn: 1,
        reported: true,
      });
    },
    sendToTerminal: () => Promise.resolve({ started: true, status: "working", turn: 1 }),
  };
  return { client, dispatch };
}

function probePortOpen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = createConnection({ host: "127.0.0.1", port });
    const done = (open: boolean): void => {
      sock.destroy();
      resolve(open);
    };
    sock.setTimeout(300, () => { done(false); });
    sock.on("connect", () => { done(true); });
    sock.on("error", () => { done(false); });
  });
}

function buildAiMachineView(): HerdrMachineView {
  return {
    name: "orca-ai",
    target: "via:sudo -n -u orca-ai env -i sh -c",
    id: "ai-machine-1",
    host: hostname(),
    version: "0.9.0",
    state: "connected",
  };
}

function createAuthHeaders(token: string): Record<string, string> {
  return {
    [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION,
    authorization: `Bearer ${token}`,
    "content-type": "application/json",
  };
}

it("runs real ephemeral loopback probe via stdin, gates launches on isolation self-check, and restricts endpoints to owner", async () => {
  const root = makeTempDir("orca-iso-int-");
  const fakeOwnerHome = join(root, "owner-home");
  const fakeTmpDir = join(root, "fake-tmp");
  mkdirSync(fakeOwnerHome, { recursive: true, mode: 0o700 });
  mkdirSync(fakeTmpDir, { recursive: true, mode: 0o700 });
  chmodSync(fakeOwnerHome, 0o700);
  const capturedExecs: RemoteExecParams[] = [];
  const capturedRuns: HerdrRunParams[] = [];
  let probeFailLoopback = false;
  let capturedProbePort = 0;

  const { client, dispatch } = createMockHerdr({
    machines: [buildAiMachineView()],
    onExec: (execParams) => {
      capturedExecs.push(execParams);
      if (execParams.inputBase64 !== undefined) {
        const decoded = Buffer.from(execParams.inputBase64, "base64").toString("utf8");
        if (decoded.includes("hookSource")) {
          return { code: 0, stdout: JSON.stringify({ dir: "/tmp/ai-h", hookPath: "/tmp/ai-h/h.mjs", settingsPath: "/tmp/ai-h/s.json", credPath: "/tmp/ai-h/c.json" }) };
        }
        capturedProbePort = parseJson(decoded, z.object({ ownerLoopbackPort: z.number() })).ownerLoopbackPort;
      }
      return { code: 0, stdout: buildProbeReportJson({ loopbackReachable: probeFailLoopback }) };
    },
    onRunTerminal: (runParams) => { capturedRuns.push(runParams); },
  });

  const server = await startServer({
    configOptions: { homeDir: fakeOwnerHome, env: { ORCA_HOME: join(root, "orca-home"), ORCA_PORT: "0", HOME: fakeOwnerHome } },
    herdrClient: client, herdrDispatch: dispatch, hostInspectorDeps: { publicTmpDirs: [fakeTmpDir] },
    runOwnerSideTcpProbe: () => Promise.resolve(probeFailLoopback ? { blocked: false, code: "connected" } : { blocked: true, code: "fast_rejected" }),
  });
  runningServers.push(server);
  const authHeaders = createAuthHeaders(server.ownerToken);

  expect(capturedProbePort).toBeGreaterThan(0);
  expect(await probePortOpen(capturedProbePort)).toBe(false);
  expect(capturedExecs.some((e) => e.argv.join(" ").includes(String(capturedProbePort)))).toBe(false);

  const status1 = parseJson(await (await fetch(`${server.baseUrl}/api/isolation/status`, { headers: authHeaders })).text(), IsolationStatusOutputSchema);
  expect(status1.state).toBe("isolated");
  expect(status1.bannerRed).toBe(false);

  const roleToken = server.authService.issueCredential({ kind: "standalone_agent", machineCode: "m1", agentId: "m1:t1" }, 300, { origin: "restricted_hook" }).token;
  expect((await fetch(`${server.baseUrl}/api/isolation/status`, { headers: createAuthHeaders(roleToken) })).status).toBe(403);

  const launchRes = await fetch(`${server.baseUrl}/api/agents/launch`, {
    method: "POST", headers: authHeaders,
    body: JSON.stringify({ provider: "claude_code", cwd: join(fakeOwnerHome, "my-repo"), args: [] }),
  });
  expect(launchRes.status).toBe(200);
  expect(parseJson(await launchRes.text(), LaunchAgentOutputSchema).isolationMode).toBe("ai_account");
  expect(capturedRuns[0]?.on).toBe("orca-ai");
  expect(capturedRuns[0]?.cwd).toBeUndefined();
  expect(capturedRuns[0]?.env?.["DISABLE_TELEMETRY"]).toBe("1");

  probeFailLoopback = true;
  const failedStatus = parseJson(await (await fetch(`${server.baseUrl}/api/isolation/check`, { method: "POST", headers: authHeaders, body: "{}" })).text(), IsolationStatusOutputSchema);
  expect(failedStatus.state).toBe("unisolated_check_failed");
  expect(failedStatus.bannerRed).toBe(true);

  const blockedLaunch = await fetch(`${server.baseUrl}/api/agents/launch`, {
    method: "POST", headers: authHeaders, body: JSON.stringify({ provider: "agy", args: [] }),
  });
  expect(blockedLaunch.status).toBe(412);
  expect(await blockedLaunch.text()).toContain("ISOLATION_CHECK_FAILED");
});

it("requires explicit allowUnisolatedFallback when no AI account is configured", async () => {
  const root = makeTempDir("orca-iso-noai-");
  const fakeOwnerHome = join(root, "owner-home");
  const fakeTmpDir = join(root, "fake-tmp");
  mkdirSync(fakeOwnerHome, { recursive: true, mode: 0o700 });
  mkdirSync(fakeTmpDir, { recursive: true, mode: 0o700 });
  const { client, dispatch } = createMockHerdr({
    machines: [],
    onExec: () => ({ code: 0, stdout: "" }),
  });

  const server = await startServer({
    configOptions: { homeDir: fakeOwnerHome, env: { ORCA_HOME: join(root, "orca-home"), ORCA_PORT: "0", HOME: fakeOwnerHome } },
    herdrClient: client, herdrDispatch: dispatch, hostInspectorDeps: { publicTmpDirs: [fakeTmpDir] },
  });
  runningServers.push(server);

  const headers = createAuthHeaders(server.ownerToken);
  const denied = await fetch(`${server.baseUrl}/api/agents/launch`, {
    method: "POST", headers, body: JSON.stringify({ provider: "agy", args: [] }),
  });
  expect(denied.status).toBe(412);
  expect(await denied.text()).toContain("OWNER_ACCOUNT_DEGRADED_REQUIRED");

  const allowed = await fetch(`${server.baseUrl}/api/agents/launch`, {
    method: "POST", headers, body: JSON.stringify({ provider: "agy", args: [], allowUnisolatedFallback: true }),
  });
  expect(allowed.status).toBe(200);
  expect(parseJson(await allowed.text(), LaunchAgentOutputSchema).isolationMode).toBe("owner_account_degraded");
});

it("persists failed isolation check items across real stop() and startServer() restart and defaults fail-closed on empty DB", async () => {
  const root = makeTempDir("orca-iso-restart-");
  const fakeOwnerHome = join(root, "owner-home");
  const orcaHome = join(root, "orca-home");
  mkdirSync(fakeOwnerHome, { recursive: true, mode: 0o700 });
  chmodSync(fakeOwnerHome, 0o700);

  // 1. Empty DB starts fail-closed with bannerRed=true
  const mockEmpty = createMockHerdr({ machines: [], onExec: () => ({ code: 0, stdout: "" }) });
  const srvEmpty = await startServer({
    configOptions: { homeDir: fakeOwnerHome, env: { ORCA_HOME: orcaHome, ORCA_PORT: "0", HOME: fakeOwnerHome } },
    herdrClient: mockEmpty.client,
    herdrDispatch: mockEmpty.dispatch,
  });
  const emptyStatus = parseJson(
    await (await fetch(`${srvEmpty.baseUrl}/api/isolation/status`, { headers: createAuthHeaders(srvEmpty.ownerToken) })).text(),
    IsolationStatusOutputSchema,
  );
  expect(emptyStatus.state).toBe("unisolated_not_configured");
  expect(emptyStatus.bannerRed).toBe(true);
  await srvEmpty.stop();

  // 2. Run self-check that fails multiple checks and persists to SQLite, then stop server
  const mockFail = createMockHerdr({
    machines: [buildAiMachineView()],
    onExec: () => ({ code: 0, stdout: buildProbeReportJson({ loopbackReachable: true }) }),
  });
  const srvFail = await startServer({
    configOptions: { homeDir: fakeOwnerHome, env: { ORCA_HOME: orcaHome, ORCA_PORT: "0", HOME: fakeOwnerHome } },
    herdrClient: mockFail.client,
    herdrDispatch: mockFail.dispatch,
    runOwnerSideTcpProbe: () => Promise.resolve({ blocked: false, code: "connected" }),
  });
  const preRestart = parseJson(
    await (await fetch(`${srvFail.baseUrl}/api/isolation/status`, { headers: createAuthHeaders(srvFail.ownerToken) })).text(),
    IsolationStatusOutputSchema,
  );
  expect(preRestart.state).toBe("unisolated_check_failed");
  expect(preRestart.checks.some((c) => c.name === "owner_loopback_port_blocked" && c.status === "fail")).toBe(true);
  await srvFail.stop();

  // 3. Restart server on same ORCA_HOME with AI machine offline -> persisted failure & failed items survive restart
  const mockOffline = createMockHerdr({ machines: [], onExec: () => ({ code: 0, stdout: "" }) });
  const srvRestarted = await startServer({
    configOptions: { homeDir: fakeOwnerHome, env: { ORCA_HOME: orcaHome, ORCA_PORT: "0", HOME: fakeOwnerHome } },
    herdrClient: mockOffline.client,
    herdrDispatch: mockOffline.dispatch,
  });
  runningServers.push(srvRestarted);
  const afterRestart = parseJson(
    await (await fetch(`${srvRestarted.baseUrl}/api/isolation/status`, { headers: createAuthHeaders(srvRestarted.ownerToken) })).text(),
    IsolationStatusOutputSchema,
  );
  expect(afterRestart.state).toBe("unisolated_check_failed");
  expect(afterRestart.bannerRed).toBe(true);
  expect(afterRestart.checks.some((c) => c.name === "owner_loopback_port_blocked" && c.status === "fail")).toBe(true);
});
