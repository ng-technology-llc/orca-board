import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CONTRACT_VERSION, CONTRACT_VERSION_HEADER, ListAgentsOutputSchema,
  ListRolesOutputSchema, RemoteRepoProjectIdSchema, SpawnRoleOutputSchema,
  WorkGroupIdSchema, parseJson,
} from "@orca-board/contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionLocatorPort } from "./adapters/conversation-types.ts";
import type { HerdrDispatchPort } from "./adapters/herdr-dispatch.ts";
import { fakeHcExecResult } from "./adapters/herdr-exec-test-fixture.ts";
import type { HerdrClientPort, HerdrFactEvent, HerdrTerminal } from "./adapters/herdr-types.ts";
import { startServer, type RunningServer } from "./index.ts";
import { loadActiveCrashEntries } from "./service/board-machine-registry.ts";

const PROJECT_ID = RemoteRepoProjectIdSchema.parse("repo:0123456789abcdef01234567");
const WORK_GROUP_ID = WorkGroupIdSchema.parse("m1:wg-rev-e2e");
const tempDirs: string[] = [];
const servers: RunningServer[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    const srv = servers.pop();
    if (srv !== undefined) await srv.stop();
  }
  while (tempDirs.length > 0) {
    const d = tempDirs.pop();
    if (d !== undefined) rmSync(d, { recursive: true, force: true });
  }
});

function writeQuotaScript(dir: string, payload: unknown): string {
  const path = join(dir, "agy-swap");
  writeFileSync(path, `#!/usr/bin/env bash\ncat << 'JSON'\n${JSON.stringify(payload)}\nJSON\n`, { encoding: "utf8", mode: 0o700 });
  chmodSync(path, 0o700);
  return path;
}

function callApi(server: RunningServer, method: "GET" | "POST", path: string, body?: unknown): Promise<Response> {
  return fetch(`${server.baseUrl}/api${path}`, {
    method,
    headers: {
      authorization: `Bearer ${server.ownerToken}`,
      [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

function makeEventfulHerdr(projectDir: string, initialTerminals: readonly HerdrTerminal[] = []) {
  const terminals = new Map<string, HerdrTerminal>();
  const seed: HerdrTerminal = {
    address: "seed-0", parent: null, labels: {}, argv: ["bash"], cwd: projectDir,
    state: "live", created_ms: Date.now() - 2000, title: "shell", turn: 0, reported: true,
  };
  terminals.set(seed.address, seed);
  for (const t of initialTerminals) terminals.set(t.address, t);
  let seq = 10;
  let onEventHandler: ((ev: HerdrFactEvent) => Promise<void>) | null = null;
  const emit = async (ev: Omit<HerdrFactEvent, "seq">): Promise<void> => {
    seq += 1;
    if (onEventHandler !== null) await onEventHandler({ ...ev, seq });
  };
  const herdrClient: HerdrClientPort = {
    start: (h) => {
      onEventHandler = (ev) => Promise.resolve(h.onEvent(ev));
      return Promise.resolve(h.onSnapshot({ source: "initial", seq: 0, terminals: [...terminals.values()], machines: [] }));
    },
    close: () => Promise.resolve(),
    isConnected: () => true,
    listTerminals: () => Promise.resolve({ terminals: [...terminals.values()], hidden_finished: 0, machines: [] }),
    listMachines: () => Promise.resolve([]),
    readTerminalScreen: () => Promise.resolve({ text: "", complete: true, how: "pty" }),
    putTerminalFile: () => Promise.resolve({ path: "", bytes: 0 }),
    execOnMachine: () => Promise.resolve(fakeHcExecResult()),
    interruptTerminal: (p) => {
      const cur = terminals.get(p.terminal);
      if (cur !== undefined) terminals.set(p.terminal, { ...cur, state: "finished", exit_code: 0 });
      return Promise.resolve({ outcome: "exited", key: "ctrl_c" });
    },
  };
  const herdrDispatch: HerdrDispatchPort = {
    runTerminal: vi.fn<HerdrDispatchPort["runTerminal"]>().mockImplementation(async (params) => {
      seq += 1;
      const addr = `role-t-${String(seq)}`;
      const term: HerdrTerminal = {
        address: addr, parent: null, labels: params.labels ?? {}, argv: [...params.argv], cwd: params.cwd ?? projectDir,
        state: "live", created_ms: Date.now(), title: params.name ?? "role", turn: 0, reported: true,
      };
      terminals.set(addr, term);
      await emit({ type: "created", terminal: addr, data: term });
      return term;
    }),
    sendToTerminal: vi.fn(() => Promise.resolve({ turn: 1 })),
  };
  return { herdrClient, herdrDispatch, terminals, emit };
}

function writeOversizedTranscript(filePath: string, model: string, wakeId: string): void {
  const filler = `${JSON.stringify({ type: "USER_INPUT", content: "x".repeat(900) })}\n`;
  const chunks = Array.from({ length: 2450 }, () => filler).join("");
  const tail = [
    JSON.stringify({ type: "USER_INPUT", content: `<USER_REQUEST>[wake:${wakeId}] continue</USER_REQUEST>` }),
    JSON.stringify({ type: "PLANNER_RESPONSE", model, content: "latest tail turn" }),
  ].join("\n");
  writeFileSync(filePath, `${chunks}${tail}\n`, "utf8");
}

function makeStaticLocator(transcriptPath: string, sessionId: string): SessionLocatorPort {
  return {
    locate: () => Promise.resolve({
      kind: "located",
      session: { sessionId, provider: "agy", filePath: transcriptPath, fullFilePath: null, fileExists: true, title: null },
    }),
  };
}

function makeProjectResolver() {
  return {
    resolveProject: () => Promise.resolve({ kind: "remote_repo" as const, id: PROJECT_ID, machineCode: null, name: "repo" }),
    clearCache: () => undefined,
  };
}

async function emitCompletedTurn(
  fake: ReturnType<typeof makeEventfulHerdr>,
  terminalAddress: string,
): Promise<void> {
  await fake.emit({ type: "status", terminal: terminalAddress, data: { status: { state: "working" } } });
  await fake.emit({ type: "turn", terminal: terminalAddress, data: { turn: 1 } });
  await fake.emit({ type: "status", terminal: terminalAddress, data: { status: { state: "done" } } });
}

async function setupOversizedEventServer() {
  const orcaHome = mkdtempSync(join(tmpdir(), "orca-rev-ev-"));
  tempDirs.push(orcaHome);
  const projectDir = join(orcaHome, "repo");
  mkdirSync(projectDir, { recursive: true });
  mkdirSync(join(orcaHome, "config"), { recursive: true });
  const fakeSwap = writeQuotaScript(orcaHome, {
    schemaVersion: 1, activeAccountNumber: 13,
    accounts: [
      { number: 13, email: "a@example.com", active: true, disabled: false, quarantined: false, usageStatus: "ok", usage: { "gemini-5h": { usedPct: 50, resetsAt: "2026-12-07T18:00:00Z" } } },
      { number: 14, email: "b@example.com", active: false, disabled: false, quarantined: false, usageStatus: "ok", usage: { "gemini-5h": { usedPct: 10, resetsAt: "2026-12-07T18:00:00Z" } } },
    ],
  });
  writeFileSync(join(orcaHome, "config", "config.toml"), [
    "[providers.agy]",
    `launch_command = [${JSON.stringify(fakeSwap)}, "run", "{slot}", "--no-failover", "--"]`,
    `quota_command = [${JSON.stringify(fakeSwap)}, "list", "--json"]`,
    '[[models]]\nrole = "worker"\nprovider = "agy"\nmodel = "Gemini 4 Neon (High)"',
  ].join("\n"), "utf8");
  const transcriptPath = join(orcaHome, "large-transcript.jsonl");
  const fake = makeEventfulHerdr(projectDir);
  const server = await startServer({
    configOptions: { env: { ORCA_HOME: orcaHome, ORCA_PORT: "0" } },
    herdrClient: fake.herdrClient, herdrDispatch: fake.herdrDispatch,
    sessionLocator: makeStaticLocator(transcriptPath, "s-large"),
    projectResolver: makeProjectResolver(),
  });
  servers.push(server);
  return { server, fake, transcriptPath };
}

describe("PR #159 end-to-end event-driven verification and failover", () => {
  it("triggers model verification and quota failover automatically from terminal events on >2.2MB files", async () => {
    const { server, fake, transcriptPath } = await setupOversizedEventServer();
    const spawnRes = await callApi(server, "POST", "/roles/spawn", {
      projectId: PROJECT_ID, role: "worker", workGroupId: WORK_GROUP_ID, issueNumber: 110, allowUnisolatedFallback: true,
    });
    expect(spawnRes.status).toBe(200);
    const first = parseJson(await spawnRes.text(), SpawnRoleOutputSchema).roleInstance;
    expect(first.accountSlot).toBe(14);
    expect(first.modelVerificationStatus).toBe("pending");

    writeOversizedTranscript(transcriptPath, "gemini-4-neon-low", "wake:after2mb");
    await emitCompletedTurn(fake, first.terminalId.slice(3));

    await vi.waitFor(async () => {
      const roles = parseJson(await (await callApi(server, "GET", "/roles?includeStopped=true")).text(), ListRolesOutputSchema).roles;
      expect(roles.find((r) => r.roleInstanceId === first.roleInstanceId)?.modelVerificationStatus).toBe("mismatched");
      expect(roles.find((r) => r.roleInstanceId !== first.roleInstanceId && r.lifecycleState === "running")?.accountSlot).toBe(13);
    });

    const second = parseJson(await (await callApi(server, "GET", "/roles")).text(), ListRolesOutputSchema).roles[0];
    if (second === undefined) throw new Error("expected replacement role");
    writeOversizedTranscript(transcriptPath, "gemini-4-neon-high", "wake:after2mb2");
    const secondStored = server.store.roleRuntime.getRoleInstance(second.roleInstanceId);
    if (secondStored?.logFilePath === null || secondStored?.logFilePath === undefined) throw new Error("expected agy.log");
    const logFiller = "INFO normal agy activity line padding padding padding padding\n".repeat(38_000);
    writeFileSync(secondStored.logFilePath, `${logFiller}ERROR agent executor error: Individual quota reached. Resets in 3h\n`, "utf8");

    await emitCompletedTurn(fake, second.terminalId.slice(3));
    await vi.waitFor(() => {
      const latestSecond = server.store.roleRuntime.getRoleInstance(second.roleInstanceId);
      expect(latestSecond?.roleInstance.modelVerificationStatus).toBe("matched");
      expect(latestSecond?.roleInstance.lifecycleState).toBe("stopped");
      expect(server.store.hub.listHubAlerts().some((a) => a.kind === "quota_exhausted")).toBe(true);
    });
  });
});

async function runFirstBootMutations(
  srv1: RunningServer,
  fake1: ReturnType<typeof makeEventfulHerdr>,
  configFile: string,
) {
  const concResponses = await Promise.all(
    [1, 2, 3, 4, 5].map((issueNumber) =>
      callApi(srv1, "POST", "/roles/spawn", {
        projectId: PROJECT_ID, role: "worker", workGroupId: WORK_GROUP_ID, issueNumber, allowUnisolatedFallback: true,
      }),
    ),
  );
  expect(concResponses.map((r) => r.status).sort()).toEqual([200, 200, 200, 409, 409]);

  writeFileSync(configFile, '[server]\nport = 0\n[[models]]\nrole = "liaison"\nprovider = "agy"\nmodel = "Gemini 4 Carbon"\n', "utf8");
  const liaisonRes = await callApi(srv1, "POST", "/roles/spawn", {
    projectId: PROJECT_ID, role: "liaison", workGroupId: null, issueNumber: null, allowUnisolatedFallback: true,
  });
  expect(liaisonRes.status).toBe(200);
  const liaison = parseJson(await liaisonRes.text(), SpawnRoleOutputSchema).roleInstance;
  expect(liaison.provider).toBe("agy");

  writeFileSync(configFile, '[server]\nport = "broken"\n', "utf8");
  const badCfgRes = await callApi(srv1, "POST", "/roles/spawn", {
    projectId: PROJECT_ID, role: "diagnostician", workGroupId: WORK_GROUP_ID, issueNumber: 9, allowUnisolatedFallback: true,
  });
  expect(badCfgRes.status).toBe(400);
  writeFileSync(configFile, '[server]\nport = 0\n[[models]]\nrole = "liaison"\nprovider = "agy"\nmodel = "Gemini 4 Carbon"\n', "utf8");

  const firstWorker = parseJson(await (await callApi(srv1, "GET", "/roles?role=worker")).text(), ListRolesOutputSchema).roles[0];
  if (firstWorker === undefined) throw new Error("expected worker");
  await fake1.emit({ type: "finished", terminal: firstWorker.terminalId.slice(3), data: { exit_code: 1 } });
  return { liaison, firstWorker };
}

describe("PR #159 end-to-end restart backfill, crash badge, live config, and concurrency", () => {
  it("backfills pending verification on restart snapshot_reconciled, preserves crashed unisolated badge, live-reloads default config, and enforces concurrent limit", async () => {
    const orcaHome = mkdtempSync(join(tmpdir(), "orca-rev-restart-"));
    tempDirs.push(orcaHome);
    const projectDir = join(orcaHome, "repo");
    mkdirSync(projectDir, { recursive: true });
    mkdirSync(join(orcaHome, "config"), { recursive: true });
    const configFile = join(orcaHome, "config", "config.toml");
    writeFileSync(configFile, '[server]\nport = 0\n', "utf8");
    const transcriptPath = join(orcaHome, "restart-transcript.jsonl");
    writeFileSync(transcriptPath, `${JSON.stringify({ type: "PLANNER_RESPONSE", model: "gemini-4-carbon-high", content: "ok" })}\n`, "utf8");

    const prevOrcaHome = process.env["ORCA_HOME"];
    process.env["ORCA_HOME"] = orcaHome;
    try {
      const fake1 = makeEventfulHerdr(projectDir);
      const srv1 = await startServer({
        herdrClient: fake1.herdrClient, herdrDispatch: fake1.herdrDispatch,
        sessionLocator: makeStaticLocator(transcriptPath, "s-rst"),
        projectResolver: makeProjectResolver(),
      });
      servers.push(srv1);
      const { liaison, firstWorker } = await runFirstBootMutations(srv1, fake1, configFile);
      await srv1.stop();
      servers.pop();

      const liveLiaisonTerm: HerdrTerminal = {
        address: liaison.terminalId.slice(3),
        parent: null,
        labels: { "orca.managed": "1", "orca.provider": "agy", "orca.role": "liaison", "orca.isolation": "owner_account_degraded" },
        argv: ["agy"], cwd: projectDir, state: "live", created_ms: Date.now() - 500, title: "liaison", turn: 1, reported: true, status: { state: "done" },
      };
      const crashedWorkerTerm: HerdrTerminal = {
        address: firstWorker.terminalId.slice(3),
        parent: null,
        labels: {}, argv: ["agy"], cwd: projectDir, state: "finished", exit_code: 1,
        created_ms: Date.now() - 500, finished_ms: Date.now() - 100, title: "worker", turn: 0, reported: true,
      };
      const fake2 = makeEventfulHerdr(projectDir, [liveLiaisonTerm, crashedWorkerTerm]);
      const srv2 = await startServer({
        herdrClient: fake2.herdrClient, herdrDispatch: fake2.herdrDispatch,
        sessionLocator: makeStaticLocator(transcriptPath, "s-rst"),
        projectResolver: makeProjectResolver(),
      });
      servers.push(srv2);

      const restoredCrash = loadActiveCrashEntries(srv2.store, new Date().toISOString()).find((e) => e.agentId === firstWorker.agentId);
      expect(restoredCrash?.entry.summary.isolationMode).toBe("owner_account_degraded");
      const agentsAfterRestart = parseJson(await (await callApi(srv2, "GET", "/agents")).text(), ListAgentsOutputSchema);
      const crashedWorker = agentsAfterRestart.projects[0]?.agents.find((a) => a.id === firstWorker.agentId);
      expect(crashedWorker?.status).toBe("error");
      expect(crashedWorker?.isolationMode).toBe("owner_account_degraded");
      await vi.waitFor(async () => {
        const roles = parseJson(await (await callApi(srv2, "GET", "/roles?role=liaison")).text(), ListRolesOutputSchema).roles;
        expect(roles.find((r) => r.roleInstanceId === liaison.roleInstanceId)?.modelVerificationStatus).toBe("matched");
      });
    } finally {
      if (prevOrcaHome === undefined) delete process.env["ORCA_HOME"];
      else process.env["ORCA_HOME"] = prevOrcaHome;
    }
  });
});
