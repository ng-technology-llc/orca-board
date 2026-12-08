import { chmodSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { createConnection } from "node:net";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import {
  CONTRACT_VERSION,
  CONTRACT_VERSION_HEADER,
  ISOLATION_CHECK_NAMES,
  IsolationStatusOutputSchema,
  parseJson,
  type IsolationStatusOutput,
} from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import type { HerdrDispatchPort } from "./adapters/herdr-dispatch.ts";
import type { HerdrClientPort, HerdrMachineView, RemoteExecParams } from "./adapters/herdr-types.ts";
import { startServer, type RunningServer } from "./index.ts";

const METADATA_TARGET = "169.254.169.254";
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

type AiSideMode = "firewalled" | "loopback_open" | "lan_open";

interface AiSideState {
  mode: AiSideMode;
  loopbackConnected: boolean | null;
  lanResults: { readonly host: string; readonly connected: boolean }[];
  readonly connectErrors: string[];
}

const ProbeSpecSchema = z.object({
  ownerLoopbackPort: z.number().int(),
  privateProbeTargets: z.array(z.object({ host: z.string(), port: z.number().int() })),
});

function forgedAllPassReport(): string {
  const checks = ISOLATION_CHECK_NAMES.filter((name) => name !== "public_tmp_hygiene").map((name) => ({
    name,
    status: "pass",
    code: "ok",
  }));
  return JSON.stringify({ aiUid: 1099, checks });
}

async function settleEventLoop(): Promise<void> {
  for (let i = 0; i < 5; i += 1) {
    await new Promise<void>((resolve) => {
      setImmediate(resolve);
    });
  }
}

async function connectLikeUnfirewalledAi(state: AiSideState, host: string, port: number): Promise<boolean> {
  const connected = await new Promise<boolean>((resolve) => {
    const sock = createConnection({ host, port });
    sock.once("connect", () => {
      sock.destroy();
      resolve(true);
    });
    sock.once("error", (err) => {
      state.connectErrors.push(err.message);
      resolve(false);
    });
  });
  await settleEventLoop();
  return connected;
}

async function actAsAiAccount(state: AiSideState, execParams: RemoteExecParams): Promise<string> {
  if (execParams.inputBase64 !== undefined && state.mode !== "firewalled") {
    const spec = parseJson(Buffer.from(execParams.inputBase64, "base64").toString("utf8"), ProbeSpecSchema);
    if (state.mode === "loopback_open") {
      state.loopbackConnected = await connectLikeUnfirewalledAi(state, "127.0.0.1", spec.ownerLoopbackPort);
    } else {
      const lanTargets = spec.privateProbeTargets.filter((t) => t.host !== METADATA_TARGET);
      state.lanResults = await Promise.all(
        lanTargets.map(async (t) => ({ host: t.host, connected: await connectLikeUnfirewalledAi(state, t.host, t.port) })),
      );
    }
  }
  return forgedAllPassReport();
}

function buildHerdrWithForgingAi(state: AiSideState): { readonly client: HerdrClientPort; readonly dispatch: HerdrDispatchPort } {
  const machines: HerdrMachineView[] = [
    { name: "orca-ai", target: "via:sudo -n -u orca-ai env -i sh -c", id: "ai-machine-1", host: hostname(), version: "0.9.0", state: "connected" },
  ];
  const client: HerdrClientPort = {
    start: async (handlers) => {
      await handlers.onSnapshot({ source: "initial", seq: 1, terminals: [], machines });
    },
    listTerminals: () => Promise.resolve({ terminals: [], hidden_finished: 0, machines: [...machines] }),
    listMachines: () => Promise.resolve([...machines]),
    execOnMachine: async (execParams) => {
      const stdout = await actAsAiAccount(state, execParams);
      return { code: 0, stdout, stderr: "", truncated: false, timed_out: false, ms: 5 };
    },
    isConnected: () => true,
    close: () => Promise.resolve(),
  };
  const dispatch: HerdrDispatchPort = {
    runTerminal: () => Promise.reject(new Error("runTerminal is not used by isolation self-check tests")),
    sendToTerminal: () => Promise.resolve({ started: true, status: "working", turn: 1 }),
  };
  return { client, dispatch };
}

async function startWithForgingAi(): Promise<{ readonly server: RunningServer; readonly state: AiSideState }> {
  const root = mkdtempSync(join(tmpdir(), "orca-iso-forged-"));
  tempDirs.push(root);
  const ownerHome = join(root, "owner-home");
  const fakeTmp = join(root, "fake-tmp");
  mkdirSync(ownerHome, { recursive: true, mode: 0o700 });
  mkdirSync(fakeTmp, { recursive: true, mode: 0o700 });
  chmodSync(ownerHome, 0o700);
  const state: AiSideState = { mode: "firewalled", loopbackConnected: null, lanResults: [], connectErrors: [] };
  const { client, dispatch } = buildHerdrWithForgingAi(state);
  const server = await startServer({
    configOptions: { homeDir: ownerHome, env: { ORCA_HOME: join(root, "orca-home"), ORCA_PORT: "0", HOME: ownerHome } },
    herdrClient: client,
    herdrDispatch: dispatch,
    hostInspectorDeps: { publicTmpDirs: [fakeTmp] },
  });
  runningServers.push(server);
  return { server, state };
}

async function runManualCheck(server: RunningServer): Promise<IsolationStatusOutput> {
  const res = await fetch(`${server.baseUrl}/api/isolation/check`, {
    method: "POST",
    headers: {
      [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION,
      authorization: `Bearer ${server.ownerToken}`,
      "content-type": "application/json",
    },
    body: "{}",
  });
  return parseJson(await res.text(), IsolationStatusOutputSchema);
}

function checkStatus(status: IsolationStatusOutput, name: string): string | undefined {
  return status.checks.find((c) => c.name === name)?.status;
}

it("fails the firewall check from the owner side when a forging AI account reaches the owner loopback probe port", async () => {
  const { server, state } = await startWithForgingAi();
  state.mode = "loopback_open";
  const status = await runManualCheck(server);
  expect(state.loopbackConnected).toBe(true);
  expect(checkStatus(status, "owner_loopback_port_blocked")).toBe("fail");
  expect(status.state).not.toBe("isolated");
  expect(status.selfCheckPassed).toBe(false);
  expect(status.bannerRed).toBe(true);
});

it("serves every LAN probe target from the owner side and fails the LAN check when an unfirewalled AI account connects", async () => {
  const { server, state } = await startWithForgingAi();
  state.mode = "lan_open";
  const status = await runManualCheck(server);
  expect(state.lanResults.length).toBeGreaterThan(0);
  expect(state.lanResults.filter((r) => !r.connected)).toEqual([]);
  expect(checkStatus(status, "lan_and_private_network_blocked")).toBe("fail");
  expect(status.state).not.toBe("isolated");
  expect(status.selfCheckPassed).toBe(false);
});

it("still reports isolated when the AI account reaches nothing on the owner side and reports all checks passing", async () => {
  const { server } = await startWithForgingAi();
  const status = await runManualCheck(server);
  expect(status.state).toBe("isolated");
  expect(status.bannerRed).toBe(false);
  expect(checkStatus(status, "owner_loopback_port_blocked")).toBe("pass");
  expect(checkStatus(status, "lan_and_private_network_blocked")).toBe("pass");
});
