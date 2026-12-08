import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AUTHORIZATION_HEADER,
  AgentIdSchema,
  CONTRACT_VERSION,
  CONTRACT_VERSION_HEADER,
  GithubRepoSlugSchema,
  RemoteRepoProjectIdSchema,
  parseJson,
  type IsolationCheckFailure,
} from "@orca-board/contract";
import { z } from "zod";
import type { RunningServer } from "./index.ts";

export const E2E_PROJECT_ID = RemoteRepoProjectIdSchema.parse("repo:989898989898989898989898");
export const E2E_FAKE_PRIVATE_WORD = "canary-board-e2e-private-9898";
export const E2E_FAKE_SECRET = ["ghp", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join("_");

export const E2E_EIGHT_FAILED_CHECKS: readonly IsolationCheckFailure[] = [
  { checkCode: "owner_home_access" },
  { checkCode: "owner_credentials_access" },
  { checkCode: "owner_herdr_access" },
  { checkCode: "owner_ssh_agent_access" },
  { checkCode: "owner_process_env_access" },
  { checkCode: "sudo_escalation_possible" },
  { checkCode: "loopback_firewall_bypass", params: { port: 47130, networkFamily: "ipv4" } },
  { checkCode: "ai_account_write_credentials", params: { credentialSource: "gh_auth" } },
];

export interface FrontGateBrowserFixture {
  readonly orcaHome: string;
  readonly privateCfgPath: string;
  readonly fakeHcBin: string;
  readonly repoDir: string;
}

function buildE2eTerminals(repoDir: string) {
  return [
    {
      address: "t1", name: "manual-claude", labels: {}, argv: ["claude"],
      cwd: repoDir, state: "live", created_ms: Date.parse("2026-12-07T10:00:00.000Z"),
      title: "", turn: 1, reported: true,
      status: { state: "working", app: "claude-code", msg: "Manual session" },
      status_ms: Date.parse("2026-12-07T10:00:00.000Z"), foreground: null,
    },
    {
      address: "t2", name: "degraded-role",
      labels: { "orca.isolation": "owner_account_degraded" }, argv: ["agy"],
      cwd: repoDir, state: "live", created_ms: Date.parse("2026-12-07T10:01:00.000Z"),
      title: "", turn: 1, reported: true,
      status: { state: "done", app: "antigravity", msg: "Degraded role ready" },
      status_ms: Date.parse("2026-12-07T10:01:00.000Z"), foreground: null,
    },
    {
      address: "t5", name: "m1-ai-worker",
      labels: { "orca.isolation": "ai_account" }, argv: ["claude"],
      cwd: repoDir, state: "live", created_ms: Date.parse("2026-12-07T10:01:30.000Z"),
      title: "", turn: 1, reported: true,
      status: { state: "working", app: "claude-code", msg: "Local AI account" },
      status_ms: Date.parse("2026-12-07T10:01:30.000Z"), foreground: null,
    },
    {
      address: "orca-ai/t3", name: "isolated-worker",
      labels: { "orca.isolation": "ai_account" }, argv: ["claude"],
      cwd: repoDir, state: "live", created_ms: Date.parse("2026-12-07T10:02:00.000Z"),
      title: "", turn: 1, reported: true,
      status: { state: "working", app: "claude-code", msg: "Isolated worker" },
      status_ms: Date.parse("2026-12-07T10:02:00.000Z"), foreground: null,
    },
    {
      address: "remote-box/t4", name: "remote-manual-claude",
      labels: {}, argv: ["claude"],
      cwd: repoDir, state: "live", created_ms: Date.parse("2026-12-07T10:02:30.000Z"),
      title: "", turn: 1, reported: true,
      status: { state: "working", app: "claude-code", msg: "Remote manual session" },
      status_ms: Date.parse("2026-12-07T10:02:30.000Z"), foreground: null,
    },
  ];
}

function buildE2eMachines() {
  return [
    {
      name: "orca-ai", target: "via", id: "hc-ai-98", host: "ai-box",
      session: "ai-98", version: "1.0.0", state: "connected",
    },
    {
      name: "remote-box", target: "via", id: "hc-remote-98", host: "remote-98",
      session: "remote-98", version: "1.0.0", state: "connected",
    },
  ];
}

export function createFrontGateBrowserFixture(rootDir: string): FrontGateBrowserFixture {
  const orcaHome = join(rootDir, "orca-home");
  const repoDir = join(rootDir, "alpha-repo");
  const privateCfgPath = join(rootDir, "fake-private-words.toml");
  const fakeHcBin = join(rootDir, "fake-hc");
  mkdirSync(orcaHome, { recursive: true, mode: 0o700 });
  mkdirSync(repoDir, { recursive: true });
  writeFileSync(
    privateCfgPath,
    `[[rules]]\nid = "e2e-canary-private"\nregex = '''${E2E_FAKE_PRIVATE_WORD}'''\n`,
    { mode: 0o600 },
  );
  const terminals = buildE2eTerminals(repoDir);
  const machines = buildE2eMachines();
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
  writeFileSync(fakeHcBin, `${script}\n`, { encoding: "utf8", mode: 0o755 });
  chmodSync(fakeHcBin, 0o755);
  return { orcaHome, privateCfgPath, fakeHcBin, repoDir };
}

export function registerE2eRepoAndIssueWorkerToken(server: RunningServer): string {
  server.frontGateStore.registerProjectRepo({
    projectId: E2E_PROJECT_ID,
    githubRepo: GithubRepoSlugSchema.parse("acme/alpha"),
    remoteUrl: "https://github.com/acme/alpha.git",
    updatedAt: "2026-12-07T10:00:00.000Z",
  });
  return server.authService.issueCredential(
    {
      kind: "role", role: "worker", machineCode: "m2",
      projectId: E2E_PROJECT_ID, workGroupId: "m2:wg-98", issueNumber: 98,
    },
    undefined,
    { origin: "restricted_role", boundAgentId: AgentIdSchema.parse("m2:t3"), isWorkerRole: true },
  ).token;
}

export async function triggerGithubComment(
  baseUrl: string,
  roleToken: string,
  body: string,
): Promise<{ readonly status: number; readonly json: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}/api/front-gate/github`, {
    method: "POST",
    headers: {
      [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION,
      [AUTHORIZATION_HEADER]: `Bearer ${roleToken}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      projectId: E2E_PROJECT_ID,
      operation: { action: "issue_comment", issueNumber: 98, body },
    }),
  });
  return { status: res.status, json: parseJson(await res.text(), z.record(z.string(), z.unknown())) };
}
