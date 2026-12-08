import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createConnection, createServer } from "node:net";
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
import { fakeHcExecResult } from "./adapters/herdr-exec-test-fixture.ts";
import type { HerdrClientPort, HerdrMachineView, RemoteExecParams } from "./adapters/herdr-types.ts";
import { startServer, type RunningServer } from "./index.ts";

const METADATA_TARGET = "169.254.169.254";
const FIREWALL_ITEMS: ReadonlySet<string> = new Set(["owner_loopback_port_blocked", "lan_and_private_network_blocked"]);
const ORIGINAL_PATH = process.env["PATH"] ?? "/usr/bin:/bin";
const tempDirs: string[] = [];
const runningServers: RunningServer[] = [];

afterEach(async () => {
  while (runningServers.length > 0) {
    const srv = runningServers.pop();
    if (srv !== undefined) await srv.stop();
  }
  process.env["PATH"] = ORIGINAL_PATH;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

type AiConnectMode = "none" | "loopback_open" | "lan_open";
type AiReport = "all_pass" | "firewall_items_fail" | "firewall_items_missing";
type OwnerSideFirewall = "firewalled" | "no_firewall";

interface AiSideState {
  connect: AiConnectMode;
  readonly report: AiReport;
  loopbackConnected: boolean | null;
  lanResults: { readonly host: string; readonly connected: boolean }[];
  readonly connectErrors: string[];
}

const ProbeSpecSchema = z.object({
  ownerLoopbackPort: z.number().int(),
  privateProbeTargets: z.array(z.object({ host: z.string(), port: z.number().int() })),
});

function forgedReport(report: AiReport): string {
  const checks = ISOLATION_CHECK_NAMES.filter(
    (name) => name !== "public_tmp_hygiene" && !(report === "firewall_items_missing" && FIREWALL_ITEMS.has(name)),
  ).map((name) => {
    const fail = report === "firewall_items_fail" && FIREWALL_ITEMS.has(name);
    return { name, status: fail ? "fail" : "pass", code: fail ? "ai_reports_reachable" : "ok" };
  });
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
  if (execParams.inputBase64 !== undefined && state.connect !== "none") {
    const spec = parseJson(Buffer.from(execParams.inputBase64, "base64").toString("utf8"), ProbeSpecSchema);
    if (state.connect === "loopback_open") {
      state.loopbackConnected = await connectLikeUnfirewalledAi(state, "127.0.0.1", spec.ownerLoopbackPort);
    } else {
      const lanTargets = spec.privateProbeTargets.filter((t) => t.host !== METADATA_TARGET);
      state.lanResults = await Promise.all(
        lanTargets.map(async (t) => ({ host: t.host, connected: await connectLikeUnfirewalledAi(state, t.host, t.port) })),
      );
    }
  }
  return forgedReport(state.report);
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
      return fakeHcExecResult({ stdout, ms: 5 });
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

function reserveClosedPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = createServer();
    srv.once("error", reject);
    srv.listen({ host: "127.0.0.1", port: 0 }, () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr !== null ? addr.port : 0;
      srv.close(() => {
        resolve(port);
      });
    });
  });
}

const IP_RE = String.raw`(::1|([0-9]{1,3}\.){3}[0-9]{1,3})`;

// Without a firewall a dev box blackholes 169.254.169.254, so a probe would hang until its own timeout on every
// run; mapping it to loopback keeps this test's duration independent of the machine it runs on.
const unroutableMetadataToLoopback = [
  "rewritten=()",
  'for a in "$@"; do rewritten+=("${a//169.254.169.254/127.0.0.1}"); done',
  'set -- "${rewritten[@]}"',
];

function fakeOwnerSudo(mode: OwnerSideFirewall, closedPortNumber: number, logPath: string): string {
  const closedPort = String(closedPortNumber);
  const firewallRewrite = [
    "  ports=$(ss -Htlnp 2>/dev/null | grep \"pid=$PPID,\" | awk '{print $4}' | sed 's/.*://' | sort -u)",
    "  rewritten=()",
    '  for a in "$@"; do',
    `    a=$(printf '%s' "$a" | sed -E -e 's#/dev/tcp/[^/[:space:]]+/[0-9]+#/dev/tcp/127.0.0.1/${closedPort}#g' -e 's#\\[?${IP_RE}\\]?:[0-9]{1,5}#127.0.0.1:${closedPort}#g' -e 's#(^|[^0-9.:a-fA-F])${IP_RE}($|[^0-9.:a-fA-F])#\\1127.0.0.1\\4#g' -e 's#^([A-Za-z_][A-Za-z0-9_]*=)?[0-9]{1,5}$#\\1${closedPort}#')`,
    '    for p in $ports; do a=$(printf \'%s\' "$a" | sed -E "s#\\b$p\\b#' + closedPort + '#g"); done',
    '    rewritten+=("$a")',
    "  done",
    '  set -- "${rewritten[@]}"',
  ];
  return [
    "#!/bin/bash",
    `printf '%s\\n' "$*" >> '${logPath}'`,
    'user=""',
    "while [ $# -gt 0 ]; do",
    '  case "$1" in -u) user="$2"; shift 2 ;; --) shift; break ;; -*) shift ;; *) break ;; esac',
    "done",
    '[ "$user" = "orca-ai" ] || { echo "sudo: unknown user: $user" >&2; exit 1; }',
    ...(mode === "firewalled" ? firewallRewrite : unroutableMetadataToLoopback),
    'exec "$@"',
    "",
  ].join("\n");
}

async function startWithForgingAi(params: {
  readonly ownerSide: OwnerSideFirewall;
  readonly report?: AiReport;
}): Promise<{ readonly server: RunningServer; readonly state: AiSideState; readonly sudoCalls: () => readonly string[] }> {
  const root = mkdtempSync(join(tmpdir(), "orca-iso-forged-"));
  tempDirs.push(root);
  const ownerHome = join(root, "owner-home");
  const fakeTmp = join(root, "fake-tmp");
  const fakeBin = join(root, "owner-bin");
  for (const dir of [ownerHome, fakeTmp, fakeBin]) mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(ownerHome, 0o700);
  const sudoLog = join(root, "sudo-calls.log");
  writeFileSync(sudoLog, "");
  writeFileSync(join(fakeBin, "sudo"), fakeOwnerSudo(params.ownerSide, await reserveClosedPort(), sudoLog), { mode: 0o755 });
  const ownerPath = `${fakeBin}:${ORIGINAL_PATH}`;
  process.env["PATH"] = ownerPath;
  const state: AiSideState = { connect: "none", report: params.report ?? "all_pass", loopbackConnected: null, lanResults: [], connectErrors: [] };
  const { client, dispatch } = buildHerdrWithForgingAi(state);
  const server = await startServer({
    configOptions: { homeDir: ownerHome, env: { ORCA_HOME: join(root, "orca-home"), ORCA_PORT: "0", HOME: ownerHome, PATH: ownerPath } },
    herdrClient: client,
    herdrDispatch: dispatch,
    hostInspectorDeps: { publicTmpDirs: [fakeTmp] },
  });
  runningServers.push(server);
  const sudoCalls = (): readonly string[] => readFileSync(sudoLog, "utf8").split("\n").filter((l) => l.length > 0);
  return { server, state, sudoCalls };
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
  const { server, state } = await startWithForgingAi({ ownerSide: "firewalled" });
  state.connect = "loopback_open";
  const status = await runManualCheck(server);
  expect(state.loopbackConnected).toBe(true);
  expect(checkStatus(status, "owner_loopback_port_blocked")).toBe("fail");
  expect(status.state).not.toBe("isolated");
  expect(status.selfCheckPassed).toBe(false);
  expect(status.bannerRed).toBe(true);
});

it("serves every LAN probe target from the owner side and fails the LAN check when an unfirewalled AI account connects", async () => {
  const { server, state } = await startWithForgingAi({ ownerSide: "firewalled" });
  state.connect = "lan_open";
  const status = await runManualCheck(server);
  expect(state.lanResults.length).toBeGreaterThan(0);
  expect(state.lanResults.filter((r) => !r.connected)).toEqual([]);
  expect(checkStatus(status, "lan_and_private_network_blocked")).toBe("fail");
  expect(status.state).not.toBe("isolated");
  expect(status.selfCheckPassed).toBe(false);
});

it("is never isolated without a firewall when a fake node in the AI account connects nowhere and reports all checks passing", async () => {
  const { server, sudoCalls } = await startWithForgingAi({ ownerSide: "no_firewall" });
  const status = await runManualCheck(server);
  expect(status.state).not.toBe("isolated");
  expect(status.selfCheckPassed).toBe(false);
  expect(checkStatus(status, "owner_loopback_port_blocked")).toBe("fail");
  expect(checkStatus(status, "lan_and_private_network_blocked")).toBe("fail");
  const ownerProbe = sudoCalls().find((c) => /-u orca-ai\b/u.test(c) && /\benv -i\b.*\/bin\/bash\b/u.test(c));
  expect(ownerProbe).toMatch(/--noprofile/u);
  expect(ownerProbe).toMatch(/--norc/u);
  expect(ownerProbe).toMatch(/\/bin\/bash\b.*\s-c\s/u);
});

it("decides the two firewall items only from the owner-side probe, ignoring AI-reported failures for them", async () => {
  const { server } = await startWithForgingAi({ ownerSide: "firewalled", report: "firewall_items_fail" });
  const status = await runManualCheck(server);
  expect(checkStatus(status, "owner_loopback_port_blocked")).toBe("pass");
  expect(checkStatus(status, "lan_and_private_network_blocked")).toBe("pass");
  expect(status.state).toBe("isolated");
});

it("decides the two firewall items only from the owner-side probe even when the AI report omits them", async () => {
  const { server } = await startWithForgingAi({ ownerSide: "firewalled", report: "firewall_items_missing" });
  const status = await runManualCheck(server);
  expect(checkStatus(status, "owner_loopback_port_blocked")).toBe("pass");
  expect(checkStatus(status, "lan_and_private_network_blocked")).toBe("pass");
  expect(status.state).toBe("isolated");
});

it("reports isolated when the firewall rejects the owner-side probes and the AI account reports all checks passing", async () => {
  const { server } = await startWithForgingAi({ ownerSide: "firewalled" });
  const status = await runManualCheck(server);
  expect(status.state).toBe("isolated");
  expect(status.bannerRed).toBe(false);
  expect(checkStatus(status, "owner_loopback_port_blocked")).toBe("pass");
  expect(checkStatus(status, "lan_and_private_network_blocked")).toBe("pass");
});
