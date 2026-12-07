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
import type { HerdrClientPort } from "./adapters/herdr-types.ts";
import { startServer, type RunningServer } from "./index.ts";

const PROJECT_A = RemoteRepoProjectIdSchema.parse("repo:aaaaaaaaaaaaaaaaaaaaaaaa");
const PROJECT_B = RemoteRepoProjectIdSchema.parse("repo:bbbbbbbbbbbbbbbbbbbbbbbb");
const FAKE_PRIVATE_WORD = "canary-http-private-4411";
const OWNER_QUOTE =
  "这条交办人原话重启后台后必须照样从对话文件重新读回内存里拦下来，不准漏拦";

const JsonObjSchema = z.record(z.string(), z.unknown());
const StringFieldSchema = z.string().min(1);

function createStubHerdrClient(): HerdrClientPort {
  return {
    start: async (handlers) => {
      await handlers.onSnapshot({ source: "initial", seq: 0, terminals: [], machines: [] });
    },
    close: () => Promise.resolve(),
    isConnected: () => true,
    listTerminals: () => Promise.resolve({ terminals: [], hidden_finished: 0, machines: [] }),
    listMachines: () => Promise.resolve([]),
    execOnMachine: () => Promise.resolve({ code: 0, stdout: "", stderr: "", truncated: false, timed_out: false, ms: 1 }),
  };
}

const dirs: string[] = [];
const servers: RunningServer[] = [];

afterEach(async () => {
  while (servers.length > 0) {
    const srv = servers.pop();
    if (srv !== undefined) await srv.stop();
  }
  while (dirs.length > 0) {
    const d = dirs.pop();
    if (d !== undefined) rmSync(d, { recursive: true, force: true });
  }
});

async function apiJson(
  baseUrl: string,
  method: "GET" | "POST",
  path: string,
  token: string,
  body?: unknown,
): Promise<{ readonly status: number; readonly json: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}/api${path}`, {
    method,
    headers: {
      [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION,
      [AUTHORIZATION_HEADER]: `Bearer ${token}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, json: parseJson(await res.text(), JsonObjSchema) };
}

function setupIsolatedEnv(): { readonly root: string; readonly orcaHome: string; readonly privateCfg: string } {
  const root = mkdtempSync(join(tmpdir(), "orca-seg6-http-"));
  dirs.push(root);
  const orcaHome = join(root, "orca-home");
  const privateCfg = join(root, "fake-private.toml");
  mkdirSync(orcaHome, { recursive: true, mode: 0o700 });
  writeFileSync(
    privateCfg,
    `[[rules]]\nid = "fake-http-private"\nregex = '''${FAKE_PRIVATE_WORD}'''\n`,
    { mode: 0o600 },
  );
  return { root, orcaHome, privateCfg };
}

async function exchangeBoardDeviceToken(baseUrl: string, ownerCliToken: string): Promise<string> {
  const otc = await apiJson(baseUrl, "POST", "/auth/one-time-code", ownerCliToken);
  expect(otc.status).toBe(200);
  const code = StringFieldSchema.parse(otc.json["code"]);
  const exchanged = await fetch(`${baseUrl}/api/auth/exchange`, {
    method: "POST",
    headers: { [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION, "content-type": "application/json" },
    body: JSON.stringify({ code }),
  });
  expect(exchanged.status).toBe(200);
  const payload = parseJson(await exchanged.text(), JsonObjSchema);
  return StringFieldSchema.parse(payload["token"]);
}

async function startTestServer(orcaHome: string, privateCfg: string): Promise<RunningServer> {
  const server = await startServer({
    configOptions: {
      env: { ORCA_HOME: orcaHome, ORCA_PORT: "0", ORCA_BOARD_PRIVATE_GITLEAKS: privateCfg },
      homeDir: "/home/virtual-seg6-owner",
    },
    herdrClient: createStubHerdrClient(),
    frontGatePorts: {
      githubCli: { execute: ({ repo, operation }) => Promise.resolve({ ok: true, data: { repo, action: operation.action } }) },
      researchLibrary: { execute: () => Promise.resolve({ ok: true, data: { ok: true } }) },
    },
  });
  servers.push(server);
  server.store.frontGate.registerProjectRepo({
    projectId: PROJECT_A, githubRepo: GithubRepoSlugSchema.parse("acme/alpha"),
    remoteUrl: "https://github.com/acme/alpha.git", updatedAt: "2026-12-07T12:00:00.000Z",
  });
  server.store.frontGate.registerProjectRepo({
    projectId: PROJECT_B, githubRepo: GithubRepoSlugSchema.parse("acme/beta"),
    remoteUrl: "https://github.com/acme/beta.git", updatedAt: "2026-12-07T12:00:00.000Z",
  });
  return server;
}

it("enforces role isolation and owner machine denial over HTTP", async () => {
  const { orcaHome, privateCfg } = setupIsolatedEnv();
  const server = await startTestServer(orcaHome, privateCfg);
  const roleToken = server.authService.issueCredential({
    kind: "role", role: "worker", machineCode: "m2",
    projectId: PROJECT_A, workGroupId: "m2:wg-http", issueNumber: 96,
  }).token;

  expect((await apiJson(server.baseUrl, "GET", "/front-gate/blocked", roleToken)).status).toBe(403);
  expect((await apiJson(server.baseUrl, "POST", "/agents/m1:t1/messages", roleToken, { text: "hi" })).status).toBe(403);
  expect((await apiJson(server.baseUrl, "POST", "/agents/launch", roleToken, { provider: "claude_code" })).status).toBe(403);
  expect((await apiJson(server.baseUrl, "GET", "/terminals/m1:t1/screen", roleToken)).status).toBe(403);
  expect((await apiJson(server.baseUrl, "GET", "/questions", roleToken)).status).toBe(403);

  const pushM1 = await apiJson(server.baseUrl, "POST", "/front-gate/push", roleToken, {
    projectId: PROJECT_A, branch: "feat/x",
    source: { kind: "machine_repo", machineCode: "m1", repoPath: "/srv/repo" },
  });
  expect(pushM1.status).toBe(403);
  expect(pushM1.json["code"]).toBe("OWNER_MACHINE_FORBIDDEN_FOR_ROLE");

  const crossGh = await apiJson(server.baseUrl, "POST", "/front-gate/github", roleToken, {
    projectId: PROJECT_B, operation: { action: "issue_list" },
  });
  expect(crossGh.status).toBe(403);
});

it("enforces board_device approval, exact fingerprint retry, and zero-content listing over HTTP", async () => {
  const { orcaHome, privateCfg } = setupIsolatedEnv();
  const server = await startTestServer(orcaHome, privateCfg);
  const roleToken = server.authService.issueCredential({
    kind: "role", role: "worker", machineCode: "m2",
    projectId: PROJECT_A, workGroupId: "m2:wg-http", issueNumber: 96,
  }).token;
  const boardToken = await exchangeBoardDeviceToken(server.baseUrl, server.ownerToken);

  const body = `Draft mentioning ${FAKE_PRIVATE_WORD}`;
  const blocked = await apiJson(server.baseUrl, "POST", "/front-gate/github", roleToken, {
    projectId: PROJECT_A, operation: { action: "issue_comment", issueNumber: 96, body },
  });
  expect(blocked.status).toBe(200);
  expect(blocked.json["outcome"]).toBe("blocked");
  const blockId = StringFieldSchema.parse(blocked.json["blockId"]);
  const fp = StringFieldSchema.parse(blocked.json["contentFingerprint"]);

  const cliApprove = await apiJson(server.baseUrl, "POST", `/front-gate/blocked/${blockId}/approve`, server.ownerToken, {
    blockId, expectedFingerprint: fp,
  });
  expect(cliApprove.status).toBe(403);
  expect(cliApprove.json["code"]).toBe("BOARD_DEVICE_CREDENTIAL_REQUIRED");

  const listed = await apiJson(server.baseUrl, "GET", "/front-gate/blocked", boardToken);
  expect(listed.status).toBe(200);
  expect(JSON.stringify(listed.json)).not.toContain(FAKE_PRIVATE_WORD);

  const approved = await apiJson(server.baseUrl, "POST", `/front-gate/blocked/${blockId}/approve`, boardToken, {
    blockId, expectedFingerprint: fp,
  });
  expect(approved.status).toBe(200);

  const retryOk = await apiJson(server.baseUrl, "POST", "/front-gate/github", roleToken, {
    projectId: PROJECT_A, operation: { action: "issue_comment", issueNumber: 96, body },
  });
  expect(retryOk.json["outcome"]).toBe("completed");

  const retryChanged = await apiJson(server.baseUrl, "POST", "/front-gate/github", roleToken, {
    projectId: PROJECT_A, operation: { action: "issue_comment", issueNumber: 96, body: `${body} extra` },
  });
  expect(retryChanged.json["outcome"]).toBe("blocked");
});

it("reloads owner quotes from persisted conversation files on backend restart and passes gh writes via stdin only", async () => {
  const { root, orcaHome, privateCfg } = setupIsolatedEnv();
  const convFile = join(orcaHome, "claude-session.jsonl");
  writeFileSync(
    convFile,
    `${JSON.stringify({ type: "user", uuid: "u-1", timestamp: "2026-12-07T12:00:00.000Z", message: { role: "user", content: OWNER_QUOTE } })}\n`,
    "utf8",
  );

  const first = await startTestServer(orcaHome, privateCfg);
  first.store.upsertAgentRecord({
    agentId: AgentIdSchema.parse("m1:t1"), terminalId: TerminalIdSchema.parse("m1:t1"),
    machineCode: "m1", provider: "claude_code", updatedAt: "2026-12-07T12:00:00.000Z",
  });
  first.store.upsertConversationSession({
    agentId: AgentIdSchema.parse("m1:t1"), sessionId: ConversationSessionIdSchema.parse("sess-restart-1"),
    provider: "claude_code", filePath: convFile, fullFilePath: null,
    nowIso: "2026-12-07T12:00:00.000Z", markCurrent: true,
  });
  await first.stop();
  servers.pop();

  const restarted = await startTestServer(orcaHome, privateCfg);
  const roleToken = restarted.authService.issueCredential({
    kind: "role", role: "worker", machineCode: "m2",
    projectId: PROJECT_A, workGroupId: "m2:wg-restart", issueNumber: 96,
  }).token;
  const quoteRes = await apiJson(restarted.baseUrl, "POST", "/front-gate/research", roleToken, {
    action: "create", content: `Summary:\n> ${OWNER_QUOTE}`, visibility: "PROTECTED",
  });
  expect(quoteRes.status).toBe(200);
  expect(quoteRes.json["outcome"]).toBe("blocked");

  // Verify github-cli-adapter sends sensitive title/body via stdin, NEVER in argv (/proc/<pid>/cmdline)
  const argvLog = join(root, "gh-argv.txt");
  const stdinLog = join(root, "gh-stdin.txt");
  const fakeGh = join(root, "fake-gh.sh");
  writeFileSync(fakeGh, `#!/bin/sh\nprintf '%s\\n' "$@" > "${argvLog}"\ncat > "${stdinLog}"\nprintf '{"id":1}'\n`);
  chmodSync(fakeGh, 0o755);
  const ghAdapter = createGithubCliAdapter({ ghBin: fakeGh });
  const ghRes = await ghAdapter.execute({
    repo: GithubRepoSlugSchema.parse("acme/alpha"),
    operation: { action: "issue_create", title: "SensitiveTitle99", body: "SensitiveBody99" },
  });
  expect(ghRes.ok).toBe(true);
  expect(readFileSync(argvLog, "utf8")).not.toContain("SensitiveTitle99");
  expect(readFileSync(argvLog, "utf8")).not.toContain("SensitiveBody99");
  expect(readFileSync(stdinLog, "utf8")).toContain("SensitiveBody99");
});
