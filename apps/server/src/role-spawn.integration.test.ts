import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CONTRACT_VERSION, CONTRACT_VERSION_HEADER, ListAgentsOutputSchema,
  ListQuotaOutputSchema, ListRolesOutputSchema, RemoteRepoProjectIdSchema,
  SpawnRoleOutputSchema, StopRoleOutputSchema, WorkGroupIdSchema, parseJson,
} from "@orca-board/contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HerdrDispatchPort } from "./adapters/herdr-dispatch.ts";
import { fakeHcExecResult } from "./adapters/herdr-exec-test-fixture.ts";
import type { HerdrClientPort, HerdrTerminal } from "./adapters/herdr-types.ts";
import { startServer, type RunningServer } from "./index.ts";

const PROJECT_ID = RemoteRepoProjectIdSchema.parse("repo:0123456789abcdef01234567");
const WORK_GROUP_ID = WorkGroupIdSchema.parse("m1:wg-int-110");
const tempDirs: string[] = [];
const servers: RunningServer[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    const srv = servers.pop();
    if (srv !== undefined) await srv.stop();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

function writeFakeQuotaBin(dir: string, name: string, jsonPayload: unknown): string {
  const path = join(dir, name);
  writeFileSync(path, `#!/usr/bin/env bash\ncat << 'JSON'\n${JSON.stringify(jsonPayload)}\nJSON\n`, { encoding: "utf8", mode: 0o700 });
  chmodSync(path, 0o700);
  return path;
}

function apiFetch(server: RunningServer, token: string, method: "GET" | "POST", path: string, body?: unknown): Promise<Response> {
  return fetch(`${server.baseUrl}/api${path}`, {
    method,
    headers: {
      authorization: `Bearer ${token}`,
      [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
}

function buildFakeHerdr(projectDir: string) {
  const liveTerminals = new Map<string, HerdrTerminal>();
  const seedTerm: HerdrTerminal = {
    address: "seed-1", parent: null, labels: {}, argv: ["bash"], cwd: projectDir,
    state: "live", created_ms: Date.now() - 1000, title: "shell", turn: 0, reported: true,
  };
  liveTerminals.set(seedTerm.address, seedTerm);
  let seq = 0;
  let emitEvent: ((ev: { readonly seq: number; readonly type: string; readonly terminal: string | null; readonly data: unknown }) => Promise<void>) | null = null;
  const herdrClient: HerdrClientPort = {
    start: (handlers) => {
      emitEvent = async (ev) => { await handlers.onEvent(ev); };
      return Promise.resolve(handlers.onSnapshot({ source: "initial", seq: 0, terminals: [seedTerm], machines: [] }));
    },
    close: () => Promise.resolve(),
    isConnected: () => true,
    listTerminals: () => Promise.resolve({ terminals: [...liveTerminals.values()], hidden_finished: 0, machines: [] }),
    listMachines: () => Promise.resolve([]),
    readTerminalScreen: () => Promise.resolve({ text: "", complete: true, how: "pty" }),
    putTerminalFile: () => Promise.resolve({ path: "", bytes: 0 }),
    execOnMachine: () => Promise.resolve(fakeHcExecResult()),
    interruptTerminal: (params) => {
      const cur = liveTerminals.get(params.terminal);
      if (cur !== undefined) liveTerminals.set(params.terminal, { ...cur, state: "finished", exit_code: 0 });
      return Promise.resolve({ outcome: "exited", key: "ctrl_c" });
    },
  };
  const runTerminal = vi.fn<HerdrDispatchPort["runTerminal"]>().mockImplementation(async (params) => {
    seq += 1;
    const addr = `t-${String(seq)}`;
    const term: HerdrTerminal = {
      address: addr, parent: null, labels: params.labels ?? {}, argv: [...params.argv], cwd: params.cwd ?? projectDir,
      state: "live", created_ms: Date.now(), title: params.name ?? "role", turn: 0, reported: true,
    };
    liveTerminals.set(addr, term);
    if (emitEvent !== null) await emitEvent({ seq, type: "created", terminal: addr, data: term });
    return term;
  });
  const herdrDispatch: HerdrDispatchPort = {
    runTerminal,
    sendToTerminal: vi.fn(() => Promise.resolve({ turn: 1 })),
  };
  return { herdrClient, herdrDispatch, runTerminal };
}

async function startRoleTestServer(orcaHome: string, projectDir: string) {
  const fakeAgySwap = writeFakeQuotaBin(orcaHome, "agy-swap", {
    schemaVersion: 1,
    activeAccountNumber: 13,
    accounts: [
      { number: 13, email: "hidden@example.com", active: true, disabled: false, quarantined: false, usageStatus: "ok", usage: { "gemini-5h": { usedPct: 60, resetsAt: "2026-12-07T18:00:00Z" } } },
      { number: 14, email: "hidden2@example.com", active: false, disabled: false, quarantined: false, usageStatus: "ok", usage: { "gemini-5h": { usedPct: 10, resetsAt: "2026-12-07T18:00:00Z" } } },
    ],
  });
  const { herdrClient, herdrDispatch, runTerminal } = buildFakeHerdr(projectDir);
  const server = await startServer({
    configOptions: { env: { ORCA_HOME: orcaHome, ORCA_PORT: "0" } },
    herdrClient,
    herdrDispatch,
    projectResolver: {
      resolveProject: () => Promise.resolve({ kind: "remote_repo", id: PROJECT_ID, machineCode: null, name: "orca-board" }),
      clearCache: () => undefined,
    },
  });
  servers.push(server);
  mkdirSync(join(orcaHome, "config"), { recursive: true });
  writeFileSync(
    join(orcaHome, "config", "config.toml"),
    [
      "[providers.agy]",
      `launch_command = [${JSON.stringify(fakeAgySwap)}, "run", "{slot}", "--no-failover", "--"]`,
      `quota_command = [${JSON.stringify(fakeAgySwap)}, "list", "--json"]`,
      '[[models]]\nrole = "worker"\nprovider = "agy"\nmodel = "Gemini 4 Neon (High)"',
    ].join("\n"),
    "utf8",
  );
  return { server, runTerminal };
}

describe("Segment 7 role spawn, quota pool, and board unisolated badge integration", () => {
  it("runs spawn/stop/list/quota over HTTP, resolves real project cwd, enforces allowedRoles, and blocks role credentials", async () => {
    const orcaHome = mkdtempSync(join(tmpdir(), "orca-role-e2e-"));
    tempDirs.push(orcaHome);
    const projectDir = join(orcaHome, "repo-copy");
    mkdirSync(projectDir, { recursive: true });
    const { server, runTerminal } = await startRoleTestServer(orcaHome, projectDir);

    const deniedRes = await apiFetch(server, server.ownerToken, "POST", "/roles/spawn", {
      projectId: PROJECT_ID, role: "worker", workGroupId: WORK_GROUP_ID, issueNumber: 110,
    });
    expect(deniedRes.status).toBe(412);

    const spawnRes = await apiFetch(server, server.ownerToken, "POST", "/roles/spawn", {
      projectId: PROJECT_ID, role: "worker", workGroupId: WORK_GROUP_ID, issueNumber: 110, allowUnisolatedFallback: true,
    });
    expect(spawnRes.status).toBe(200);
    const spawned = parseJson(await spawnRes.text(), SpawnRoleOutputSchema);
    expect(spawned.roleInstance.isolationMode).toBe("owner_account_degraded");
    expect(spawned.roleInstance.accountSlot).toBe(14);
    expect(runTerminal).toHaveBeenCalledWith(expect.objectContaining({ cwd: projectDir }));

    const agentsOut = parseJson(await (await apiFetch(server, server.ownerToken, "GET", "/agents")).text(), ListAgentsOutputSchema);
    const boardAgent = agentsOut.projects[0]?.agents.find((a) => a.id === spawned.roleInstance.agentId);
    expect(boardAgent?.isolationMode).toBe("owner_account_degraded");

    const quotaRes = await apiFetch(server, server.ownerToken, "GET", "/quota?provider=agy");
    expect(quotaRes.status).toBe(200);
    const quotaRaw = await quotaRes.text();
    expect(quotaRaw).not.toContain("hidden@example.com");
    expect(parseJson(quotaRaw, ListQuotaOutputSchema).providers[0]?.accounts).toHaveLength(2);

    const roleCred = server.authService.issueCredential({
      kind: "role", role: "worker", machineCode: "m1", projectId: PROJECT_ID,
      workGroupId: WORK_GROUP_ID, issueNumber: 110, roleInstanceId: spawned.roleInstance.roleInstanceId,
    });
    expect((await apiFetch(server, roleCred.token, "GET", "/roles")).status).toBe(403);
    expect((await apiFetch(server, roleCred.token, "GET", "/quota")).status).toBe(403);
    expect((await apiFetch(server, roleCred.token, "POST", "/roles/spawn", {
      projectId: PROJECT_ID, role: "worker", workGroupId: WORK_GROUP_ID, issueNumber: 111, allowUnisolatedFallback: true,
    })).status).toBe(403);

    const plannerCred = server.authService.issueCredential({
      kind: "role", role: "planner", machineCode: "m1", projectId: PROJECT_ID,
      workGroupId: WORK_GROUP_ID, issueNumber: 110, roleInstanceId: spawned.roleInstance.roleInstanceId,
    });
    expect((await apiFetch(server, plannerCred.token, "GET", "/roles")).status).toBe(200);

    const stopRes = await apiFetch(server, server.ownerToken, "POST", `/roles/${encodeURIComponent(spawned.roleInstance.roleInstanceId)}/stop`, { reason: "owner_requested" });
    expect(stopRes.status).toBe(200);
    expect(parseJson(await stopRes.text(), StopRoleOutputSchema)).toMatchObject({ credentialRevoked: true, releasedSlot: true });
    expect(parseJson(await (await apiFetch(server, server.ownerToken, "GET", "/roles")).text(), ListRolesOutputSchema).roles).toHaveLength(0);
  });
});
