import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AUTHORIZATION_HEADER,
  AgentIdSchema,
  CONTRACT_VERSION,
  CONTRACT_VERSION_HEADER,
  ConversationSessionIdSchema,
  GithubRepoSlugSchema,
  RemoteRepoProjectIdSchema,
  TerminalIdSchema,
  parseJson,
} from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { createGithubCliAdapter } from "./adapters/front-gate/github-cli-adapter.ts";
import { createResearchHttpAdapter } from "./adapters/front-gate/research-http-adapter.ts";
import { fakeHcExecResult } from "./adapters/herdr-exec-test-fixture.ts";
import type { HerdrClientPort } from "./adapters/herdr-types.ts";
import { startServer, type RunningServer } from "./index.ts";

const PROJECT_A = RemoteRepoProjectIdSchema.parse("repo:aaaaaaaaaaaaaaaaaaaaaaaa");
const PROJECT_B = RemoteRepoProjectIdSchema.parse("repo:bbbbbbbbbbbbbbbbbbbbbbbb");
const FAKE_PRIVATE_WORD = "canary-http-private-4411";
const OWNER_QUOTE_M2 =
  "这条来自远端AI账号机器的交办人原话重启后台后必须经herdr重新读回内存拦下来";
const OWNER_ANSWER_QUOTE =
  "交办人在第5段提问里写的自由文本回答也必须立刻进入前台原话库并拦住后续外发";

const JsonObjSchema = z.record(z.string(), z.unknown());
const StringFieldSchema = z.string().min(1);

function createStubHerdrClient(options?: { readonly includeLiveM2Agent?: boolean; readonly execLocally?: boolean }): HerdrClientPort {
  const machines = options?.includeLiveM2Agent === true
    ? [{ name: "orca-ai", target: "via", id: "hc-m2-id", host: "ai-box", session: "ai", version: "1.0.0", state: "connected" as const }]
    : [];
  const terminals = options?.includeLiveM2Agent === true
    ? [{ address: "orca-ai/t1", name: "worker-1", parent: null, labels: {}, argv: ["claude"], cwd: "/srv/project-a", state: "live" as const, created_ms: 1_700_000_000_000, title: "worker-1", turn: 1, reported: false }]
    : [];
  return {
    start: async (handlers) => { await handlers.onSnapshot({ source: "initial", seq: 0, terminals, machines }); },
    close: () => Promise.resolve(),
    isConnected: () => true,
    listTerminals: () => Promise.resolve({ terminals, hidden_finished: 0, machines }),
    listMachines: () => Promise.resolve(machines),
    execOnMachine: ({ argv }) => {
      if (options?.execLocally === true && argv.length > 0) {
        const [bin, ...rest] = argv;
        if (bin !== undefined) {
          const out = execFileSync(bin, rest);
          return Promise.resolve(fakeHcExecResult({ stdout: out }));
        }
      }
      return Promise.resolve(fakeHcExecResult());
    },
  };
}

const dirs: string[] = [];
const servers: RunningServer[] = [];
afterEach(async () => {
  while (servers.length > 0) { const srv = servers.pop(); if (srv !== undefined) await srv.stop(); }
  while (dirs.length > 0) { const d = dirs.pop(); if (d !== undefined) rmSync(d, { recursive: true, force: true }); }
});

async function apiJson(
  baseUrl: string, method: "GET" | "POST", path: string, token: string, body?: unknown,
): Promise<{ readonly status: number; readonly json: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}/api${path}`, {
    method,
    headers: {
      [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION, [AUTHORIZATION_HEADER]: `Bearer ${token}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, json: parseJson(await res.text(), JsonObjSchema) };
}

function setupIsolatedEnv() {
  const root = mkdtempSync(join(tmpdir(), "orca-seg6-http-"));
  dirs.push(root);
  const orcaHome = join(root, "orca-home");
  const privateCfg = join(root, "fake-private.toml");
  mkdirSync(orcaHome, { recursive: true, mode: 0o700 });
  writeFileSync(privateCfg, `[[rules]]\nid = "fake-http-private"\nregex = '''${FAKE_PRIVATE_WORD}'''\n`, { mode: 0o600 });
  return { root, orcaHome, privateCfg };
}

async function exchangeBoardDeviceToken(baseUrl: string, ownerCliToken: string): Promise<string> {
  const otc = await apiJson(baseUrl, "POST", "/auth/one-time-code", ownerCliToken);
  const code = StringFieldSchema.parse(otc.json["code"]);
  const exchanged = await fetch(`${baseUrl}/api/auth/exchange`, {
    method: "POST",
    headers: { [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION, "content-type": "application/json" },
    body: JSON.stringify({ code }),
  });
  return StringFieldSchema.parse(parseJson(await exchanged.text(), JsonObjSchema)["token"]);
}

async function startTestServer(orcaHome: string, privateCfg: string, opts?: { readonly includeLiveM2Agent?: boolean; readonly execLocally?: boolean }): Promise<RunningServer> {
  const server = await startServer({
    configOptions: {
      env: { ORCA_HOME: orcaHome, ORCA_PORT: "0", ORCA_BOARD_PRIVATE_GITLEAKS: privateCfg },
      homeDir: "/home/virtual-seg6-owner",
    },
    herdrClient: createStubHerdrClient(opts),
    projectResolver: {
      resolveProject: () => Promise.resolve({ id: PROJECT_A, kind: "remote_repo", machineCode: null, name: "acme/alpha" }),
      clearCache: () => undefined,
    },
    frontGatePorts: {
      githubCli: { execute: ({ repo, operation }) => Promise.resolve({ ok: true, data: { repo, action: operation.action } }) },
      researchLibrary: createResearchHttpAdapter({
        baseUrl: "http://192.168.99.88:5230", token: "fake-token",
        fetchImpl: () => Promise.reject(new Error("connect ECONNREFUSED 192.168.99.88:5230")),
      }),
    },
  });
  servers.push(server);
  server.frontGateStore.registerProjectRepo({
    projectId: PROJECT_A, githubRepo: GithubRepoSlugSchema.parse("acme/alpha"),
    remoteUrl: "https://github.com/acme/alpha.git", updatedAt: "2026-12-07T12:00:00.000Z",
  });
  server.frontGateStore.registerProjectRepo({
    projectId: PROJECT_B, githubRepo: GithubRepoSlugSchema.parse("acme/beta"),
    remoteUrl: "https://github.com/acme/beta.git", updatedAt: "2026-12-07T12:00:00.000Z",
  });
  return server;
}

it("enforces default-deny role runtime, rejects standalone_agent, and hides upstream internal IPs", async () => {
  const { orcaHome, privateCfg } = setupIsolatedEnv();
  const server = await startTestServer(orcaHome, privateCfg, { includeLiveM2Agent: true });
  const liveRoleToken = server.authService.issueCredential(
    { kind: "role", role: "worker", machineCode: "m2", projectId: PROJECT_A, workGroupId: "m2:wg-http", issueNumber: 96 },
    undefined,
    { origin: "restricted_role", boundAgentId: AgentIdSchema.parse("m2:t1"), isWorkerRole: true },
  ).token;
  const ghostRoleToken = server.authService.issueCredential(
    { kind: "role", role: "worker", machineCode: "m2", projectId: PROJECT_A, workGroupId: "m2:wg-ghost", issueNumber: 96 },
    undefined,
    { origin: "restricted_role", boundAgentId: AgentIdSchema.parse("m2:t99"), isWorkerRole: true },
  ).token;
  const standaloneToken = server.authService.issueCredential(
    { kind: "standalone_agent", machineCode: "m2", agentId: AgentIdSchema.parse("m2:t1") },
    undefined,
    { origin: "restricted_hook", boundAgentId: AgentIdSchema.parse("m2:t1") },
  ).token;

  // standalone_agent denied on all front-gate routes
  expect((await apiJson(server.baseUrl, "POST", "/front-gate/github", standaloneToken, { projectId: PROJECT_A, operation: { action: "issue_list" } })).status).toBe(403);
  expect((await apiJson(server.baseUrl, "POST", "/front-gate/push", standaloneToken, { projectId: PROJECT_A, branch: "feat/x", source: { kind: "machine_repo", machineCode: "m1", repoPath: "/srv" } })).status).toBe(403);
  // role with missing runtime (runtime === null) denied
  expect((await apiJson(server.baseUrl, "POST", "/front-gate/github", ghostRoleToken, { projectId: PROJECT_A, operation: { action: "issue_list" } })).status).toBe(403);
  // live role denied on owner-only routes, m1 machine, cross-project, protected labels, and APPROVE
  expect((await apiJson(server.baseUrl, "GET", "/front-gate/blocked", liveRoleToken)).status).toBe(403);
  expect((await apiJson(server.baseUrl, "POST", "/front-gate/push", liveRoleToken, { projectId: PROJECT_A, branch: "feat/x", source: { kind: "machine_repo", machineCode: "m1", repoPath: "/srv" } })).json["code"]).toBe("OWNER_MACHINE_FORBIDDEN_FOR_ROLE");
  expect((await apiJson(server.baseUrl, "POST", "/front-gate/github", liveRoleToken, { projectId: PROJECT_B, operation: { action: "issue_list" } })).status).toBe(403);
  expect((await apiJson(server.baseUrl, "POST", "/front-gate/github", liveRoleToken, { projectId: PROJECT_A, operation: { action: "issue_edit", issueNumber: 96, removeLabels: [".."] } })).status).toBe(400);
  expect((await apiJson(server.baseUrl, "POST", "/front-gate/github", liveRoleToken, { projectId: PROJECT_A, operation: { action: "pr_review", prNumber: 1, event: "APPROVE", body: "ok" } })).status).toBe(403);

  // Research upstream error returns fixed code only, NEVER internal IP:port
  const upstreamFail = await apiJson(server.baseUrl, "POST", "/front-gate/research", liveRoleToken, { action: "search", query: "test" });
  expect(upstreamFail.status).toBe(502);
  expect(JSON.stringify(upstreamFail.json)).not.toContain("192.168.99.88");
  expect(JSON.stringify(upstreamFail.json)).toContain("research_network_error");
});

function issueLiveM2WorkerToken(server: RunningServer, workGroupId: string): string {
  return server.authService.issueCredential(
    { kind: "role", role: "worker", machineCode: "m2", projectId: PROJECT_A, workGroupId, issueNumber: 96 },
    undefined,
    { origin: "restricted_role", boundAgentId: AgentIdSchema.parse("m2:t1"), isWorkerRole: true },
  ).token;
}

it("enforces single-use board_device approval for blocked front-gate submissions", async () => {
  const { orcaHome, privateCfg } = setupIsolatedEnv();
  const server = await startTestServer(orcaHome, privateCfg, { includeLiveM2Agent: true });
  const roleToken = issueLiveM2WorkerToken(server, "m2:wg-http");
  const boardToken = await exchangeBoardDeviceToken(server.baseUrl, server.ownerToken);

  const body = `Draft mentioning ${FAKE_PRIVATE_WORD}`;
  const blocked = await apiJson(server.baseUrl, "POST", "/front-gate/github", roleToken, {
    projectId: PROJECT_A, operation: { action: "issue_comment", issueNumber: 96, body },
  });
  const blockId = StringFieldSchema.parse(blocked.json["blockId"]);
  const fp = StringFieldSchema.parse(blocked.json["contentFingerprint"]);
  expect((await apiJson(server.baseUrl, "POST", `/front-gate/blocked/${blockId}/approve`, server.ownerToken, { blockId, expectedFingerprint: fp })).status).toBe(403);
  expect((await apiJson(server.baseUrl, "POST", `/front-gate/blocked/${blockId}/approve`, boardToken, { blockId, expectedFingerprint: fp })).status).toBe(200);
  // First retry succeeds and consumes the approval; second identical retry is blocked again
  expect((await apiJson(server.baseUrl, "POST", "/front-gate/github", roleToken, { projectId: PROJECT_A, operation: { action: "issue_comment", issueNumber: 96, body } })).json["outcome"]).toBe("completed");
  expect((await apiJson(server.baseUrl, "POST", "/front-gate/github", roleToken, { projectId: PROJECT_A, operation: { action: "issue_comment", issueNumber: 96, body } })).json["outcome"]).toBe("blocked");
});

it("captures Segment 5 question answers into owner quote matcher immediately", async () => {
  const { orcaHome, privateCfg } = setupIsolatedEnv();
  const server = await startTestServer(orcaHome, privateCfg, { includeLiveM2Agent: true });
  const roleToken = issueLiveM2WorkerToken(server, "m2:wg-http");
  const boardToken = await exchangeBoardDeviceToken(server.baseUrl, server.ownerToken);

  // Segment 5 questions.answer freeText enters owner quote matcher immediately
  const reg = server.questionService.registerQuestion(
    { kind: "role", role: "worker", machineCode: "m2", projectId: PROJECT_A, workGroupId: "m2:wg-http", issueNumber: 96 },
    { source: "cli", kind: "ask_user", askUser: { items: [{ header: "H", question: "Q?", multiSelect: false, allowFreeText: true, options: [{ label: "A", description: "d" }] }] } },
  );
  if (!reg.ok) throw new Error("register failed");
  const ans = await apiJson(server.baseUrl, "POST", `/questions/${reg.output.question.id}/answer`, boardToken, {
    questionId: reg.output.question.id,
    answer: { kind: "ask_user", answers: [{ question: "Q?", selectedLabels: [], freeText: OWNER_ANSWER_QUOTE }] },
  });
  expect(ans.status).toBe(200);
  const leakedAns = await apiJson(server.baseUrl, "POST", "/front-gate/github", roleToken, {
    projectId: PROJECT_A, operation: { action: "issue_comment", issueNumber: 96, body: OWNER_ANSWER_QUOTE },
  });
  expect(leakedAns.json["outcome"]).toBe("blocked");
});

it("reloads owner quotes from remote m2 conversation files on restart and keeps gh removeLabels out of argv", async () => {
  const { root, orcaHome, privateCfg } = setupIsolatedEnv();
  const m2ConvFile = join(orcaHome, "m2-claude-session.jsonl");
  writeFileSync(
    m2ConvFile,
    `${JSON.stringify({ type: "user", uuid: "u-m2", timestamp: "2026-12-07T12:00:00.000Z", message: { role: "user", content: OWNER_QUOTE_M2 } })}\n`,
    "utf8",
  );

  const first = await startTestServer(orcaHome, privateCfg, { includeLiveM2Agent: true, execLocally: true });
  first.store.upsertAgentRecord({
    agentId: AgentIdSchema.parse("m2:t1"), terminalId: TerminalIdSchema.parse("m2:t1"),
    machineCode: "m2", provider: "claude_code", updatedAt: "2026-12-07T12:00:00.000Z",
  });
  first.store.upsertConversationSession({
    agentId: AgentIdSchema.parse("m2:t1"), sessionId: ConversationSessionIdSchema.parse("sess-m2-1"),
    provider: "claude_code", filePath: m2ConvFile, fullFilePath: null,
    nowIso: "2026-12-07T12:00:00.000Z", markCurrent: true,
  });
  await first.stop();
  servers.pop();

  const restarted = await startTestServer(orcaHome, privateCfg, { includeLiveM2Agent: true, execLocally: true });
  const roleToken = restarted.authService.issueCredential(
    { kind: "role", role: "worker", machineCode: "m2", projectId: PROJECT_A, workGroupId: "m2:wg-restart", issueNumber: 96 },
    undefined,
    { origin: "restricted_role", boundAgentId: AgentIdSchema.parse("m2:t1"), isWorkerRole: true },
  ).token;
  const quoteRes = await apiJson(restarted.baseUrl, "POST", "/front-gate/github", roleToken, {
    projectId: PROJECT_A, operation: { action: "issue_comment", issueNumber: 96, body: OWNER_QUOTE_M2 },
  });
  expect(quoteRes.status).toBe(200);
  expect(quoteRes.json["outcome"]).toBe("blocked");

  // Verify github-cli-adapter never places removeLabels or body into argv (GET + PUT via stdin)
  const argvLog = join(root, "gh-argv.txt");
  const stdinLog = join(root, "gh-stdin.txt");
  const fakeGh = join(root, "fake-gh.sh");
  writeFileSync(
    fakeGh,
    `#!/bin/sh\nprintf '%s\\n' "$@" >> "${argvLog}"\nif echo "$*" | grep -q -- "--input"; then cat >> "${stdinLog}"; printf '[]'; else printf '[{"name":"keep-me"},{"name":"SecretLabel99"}]'; fi\n`,
  );
  chmodSync(fakeGh, 0o755);
  const ghAdapter = createGithubCliAdapter({ ghBin: fakeGh });
  const ghRes = await ghAdapter.execute({
    repo: GithubRepoSlugSchema.parse("acme/alpha"),
    operation: { action: "issue_edit", issueNumber: 96, removeLabels: ["SecretLabel99"], addLabels: ["added-label"] },
  });
  expect(ghRes.ok).toBe(true);
  expect(readFileSync(argvLog, "utf8")).not.toContain("SecretLabel99");
  expect(readFileSync(argvLog, "utf8")).not.toContain("added-label");
  expect(readFileSync(stdinLog, "utf8")).toContain('"keep-me"');
  expect(readFileSync(stdinLog, "utf8")).toContain('"added-label"');
  expect(readFileSync(stdinLog, "utf8")).not.toContain("SecretLabel99");
});
