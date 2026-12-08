import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AUTHORIZATION_HEADER,
  CONTRACT_VERSION,
  CONTRACT_VERSION_HEADER,
  GetIsolationStatusOutputSchema,
  ListAgentsOutputSchema,
  RemoteRepoProjectIdSchema,
  RoleInstanceSchema,
  parseJson,
} from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { startServer, type RunningServer } from "./index.ts";

const REPO_ID = RemoteRepoProjectIdSchema.parse("repo:980098009800980098009800");
const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

function writeFakeHcScript(binPath: string, terminals: unknown[], machines: unknown[]): void {
  const script = [
    "#!/usr/bin/env node",
    'import { createInterface } from "node:readline";',
    `const terminals = ${JSON.stringify(terminals)};`,
    `const machines = ${JSON.stringify(machines)};`,
    "const rl = createInterface({ input: process.stdin });",
    "rl.on('line', (line) => {",
    "  if (!line.trim()) return;",
    "  const { id, method } = JSON.parse(line);",
    "  if (method === 'events.subscribe') {",
    "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { seq: 1, terminals, machines } }) + '\\n');",
    "  } else if (method === 'terminal.list') {",
    "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { terminals, hidden_finished: 0, machines } }) + '\\n');",
    "  } else if (method === 'machine.list') {",
    "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { machines } }) + '\\n');",
    "  } else {",
    "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { code: 0, stdout: '', stderr: '', truncated: false, timed_out: false, ms: 1 } }) + '\\n');",
    "  }",
    "});",
  ].join("\n");
  writeFileSync(binPath, `${script}\n`, { encoding: "utf8", mode: 0o755 });
  chmodSync(binPath, 0o755);
}

async function startIsolatedServer(params: {
  readonly orcaHome: string;
  readonly rootDir: string;
  readonly fakeHcBin: string;
}): Promise<RunningServer> {
  return startServer({
    configOptions: {
      env: {
        ORCA_HOME: params.orcaHome,
        ORCA_PORT: "0",
        ORCA_HC_BIN: params.fakeHcBin,
        HC_SESSION: "isolated-board-restart-98",
        XDG_RUNTIME_DIR: join(params.rootDir, "xdg-rt"),
        XDG_DATA_HOME: join(params.rootDir, "xdg-data"),
      },
      homeDir: "/home/virtual-restart-98",
    },
    projectResolver: {
      resolveProject: () => Promise.resolve({ id: REPO_ID, kind: "remote_repo", machineCode: null, name: "alpha-repo" }),
      clearCache: () => undefined,
    },
  });
}

function buildRestartTerminals(repoDir: string) {
  return [
    {
      address: "t5", name: "m1-ai-worker", labels: { "orca.isolation": "ai_account" }, argv: ["claude"],
      cwd: repoDir, state: "live", created_ms: Date.parse("2026-12-07T10:00:00.000Z"),
      title: "", turn: 1, reported: true,
      status: { state: "working", app: "claude-code", msg: "Local isolated" },
      status_ms: Date.parse("2026-12-07T10:00:00.000Z"), foreground: null,
    },
    {
      address: "remote-box/t4", name: "remote-manual", labels: {}, argv: ["claude"],
      cwd: repoDir, state: "live", created_ms: Date.parse("2026-12-07T10:01:00.000Z"),
      title: "", turn: 1, reported: true,
      status: { state: "working", app: "claude-code", msg: "Remote manual" },
      status_ms: Date.parse("2026-12-07T10:01:00.000Z"), foreground: null,
    },
    {
      address: "remote-box/t9", name: "remote-degraded-crashed", labels: { "orca.isolation": "owner_account_degraded" }, argv: ["agy"],
      cwd: repoDir, state: "finished", exit_code: 1, created_ms: Date.parse("2026-12-07T10:02:00.000Z"),
      title: "", turn: 1, reported: true,
      status: { state: "error", app: "antigravity", msg: "Crashed role" },
      status_ms: Date.parse("2026-12-07T10:02:00.000Z"), foreground: null,
    },
  ];
}

function seedDegradedRoleAndFailure(server: RunningServer): void {
  server.store.roleRuntime.upsertRoleInstance({
    roleInstance: RoleInstanceSchema.parse({
      roleInstanceId: "rol:degraded980", agentId: "m3:t9", terminalId: "m3:t9",
      machineCode: "m3", isolationMode: "owner_account_degraded", projectId: REPO_ID,
      role: "liaison", workGroupId: null, issueNumber: null, provider: "agy",
      configuredModel: "gemini-3.1-pro", verifiedModel: "gemini-3.1-pro",
      modelVerificationStatus: "matched", accountSlot: null, singleProviderFallback: false,
      lifecycleState: "running", wakeCount: 0, maxWakeCount: 3, bypassTurnCount: 0,
      maxBypassTurnCount: 10, startedAt: "2026-12-07T10:02:00.000Z", stoppedAt: null,
    }),
    roleSlotKey: `liaison:${REPO_ID}`, configuredModelRaw: "gemini-3.1-pro",
    stagedLocation: "remote", stagedMachineName: "remote-box",
    stagedDirPath: "/tmp/staged-98", logFilePath: null, stopFailureFilePath: null,
    updatedAt: "2026-12-07T10:02:00.000Z",
  });
  server.frontGateService.setIsolationStatuses([
    {
      machineCode: "m2", machineLabel: "orca-ai", state: "self_check_failed",
      checkedAt: "2026-12-07T10:05:00.000Z",
      failedChecks: [
        { checkCode: "owner_home_access" },
        { checkCode: "loopback_firewall_bypass", params: { port: 47130, networkFamily: "ipv4" } },
      ],
      dispatchHalted: true,
    },
  ]);
}

it("persists self_check_failed isolation banner and crashed degraded role unisolated mode across real server restart", async () => {
  const rootDir = makeTempDir("orca-restart-98-");
  const orcaHome = join(rootDir, "orca-home");
  const repoDir = join(rootDir, "alpha-repo");
  const hcRun1 = join(rootDir, "fake-hc-1");
  const hcRun2 = join(rootDir, "fake-hc-2");
  mkdirSync(orcaHome, { recursive: true, mode: 0o700 });
  mkdirSync(repoDir, { recursive: true });

  const terminalsRun1 = buildRestartTerminals(repoDir);
  writeFakeHcScript(hcRun1, terminalsRun1, [
    { name: "orca-ai", target: "via", id: "hc-m2", host: "ai-box", session: "s2", version: "1.0.0", state: "connected" },
    { name: "remote-box", target: "via", id: "hc-m3", host: "remote", session: "s3", version: "1.0.0", state: "connected" },
  ]);

  const server1 = await startIsolatedServer({ orcaHome, rootDir, fakeHcBin: hcRun1 });
  try {
    seedDegradedRoleAndFailure(server1);
  } finally {
    await server1.stop();
  }

  writeFakeHcScript(hcRun2, terminalsRun1.slice(0, 2), [
    { name: "orca-ai", target: "via", id: "hc-m2", host: "ai-box", session: "s2", version: "1.0.0", state: "connected" },
    { name: "remote-box", target: "via", id: "hc-m3", host: "remote", session: "s3", version: "1.0.0", state: "unreachable" },
  ]);

  const server2 = await startIsolatedServer({ orcaHome, rootDir, fakeHcBin: hcRun2 });
  try {
    const authHeaders = {
      [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION,
      [AUTHORIZATION_HEADER]: `Bearer ${server2.ownerToken}`,
    };
    const isoRes = await fetch(`${server2.baseUrl}/api/front-gate/isolation`, { headers: authHeaders });
    expect(isoRes.status).toBe(200);
    const isoBody = parseJson(await isoRes.text(), GetIsolationStatusOutputSchema);
    expect(isoBody.overallState).toBe("self_check_failed");
    expect(isoBody.machines[0]?.dispatchHalted).toBe(true);
    expect(isoBody.machines[0]?.failedChecks).toEqual([
      { checkCode: "owner_home_access" },
      { checkCode: "loopback_firewall_bypass", params: { port: 47130, networkFamily: "ipv4" } },
    ]);

    const boardRes = await fetch(`${server2.baseUrl}/api/agents`, { headers: authHeaders });
    expect(boardRes.status).toBe(200);
    const agents = parseJson(await boardRes.text(), ListAgentsOutputSchema).projects.flatMap((p) => p.agents);
    expect(agents.find((a) => a.id === "m1:t5")?.isolationMode).toBe("ai_account");
    expect(agents.find((a) => a.id === "m3:t4")?.isolationMode).toBe("owner_account_manual");
    expect(agents.find((a) => a.id === "m3:t9")?.isolationMode).toBe("owner_account_degraded");
  } finally {
    await server2.stop();
  }
});
