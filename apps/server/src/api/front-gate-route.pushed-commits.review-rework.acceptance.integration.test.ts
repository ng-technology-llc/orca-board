// #242 验收（独立代码审查打回后补的）：4a① 打回①。
// 推送成功后才登记 front_gate_pushed_commits；登记那一步出错时，已推上去的提交没登记，同一批重推时
// git-bare-repo-adapter 用 --not --remotes=origin 把已在远端的提交排除，prepared.commits 为空，永远登记不上。
// 本测试：第一次推送的登记一步注入写库失败，再重推同一批提交。通过条件二选一：
//   A. 第一次推送整体报错、远端分支没被更新；
//   B. 重推之后 front_gate_pushed_commits 里有这批的每一个提交。
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  AUTHORIZATION_HEADER,
  AgentIdSchema,
  CONTRACT_VERSION,
  CONTRACT_VERSION_HEADER,
  GithubRepoSlugSchema,
  parseJson,
} from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { readFrontGatePushedCommitRows } from "../adapters/front-gate/sqlite-pushed-commits-rows.integration-helper.ts";
import { fakeHcExecResult } from "../adapters/herdr-exec-test-fixture.ts";
import type { HerdrClientPort } from "../adapters/herdr-types.ts";
import { startServer, type RunningServer } from "../index.ts";
import {
  INT_NOREPLY_EMAIL,
  INT_PROJECT_ID,
  gitIn,
  initTempGitWorkspace,
  type TempGitWorkspace,
} from "../service/front-gate/git-bundle-gitleaks.integration-helper.ts";

const JsonObjSchema = z.record(z.string(), z.unknown());
const BRANCH = "feat/record-fails-once";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
});

function createLiveM2HerdrClient(): HerdrClientPort {
  const machines = [
    { name: "orca-ai", target: "via", id: "hc-m2-id", host: "ai-box", session: "ai", version: "1.0.0", state: "connected" as const },
  ];
  const terminals = [
    {
      address: "orca-ai/t1", name: "worker-1", parent: null, labels: {}, argv: ["claude"], cwd: "/srv/project",
      state: "live" as const, created_ms: 1_700_000_000_000, title: "worker-1", turn: 1, reported: false,
    },
  ];
  return {
    start: async (handlers) => { await handlers.onSnapshot({ source: "initial", seq: 0, terminals, machines }); },
    close: () => Promise.resolve(),
    isConnected: () => true,
    listTerminals: () => Promise.resolve({ terminals, hidden_finished: 0, machines }),
    listMachines: () => Promise.resolve(machines),
    execOnMachine: () => Promise.resolve(fakeHcExecResult()),
  };
}

async function startIsolatedServer(ws: TempGitWorkspace): Promise<RunningServer> {
  const orcaHome = join(ws.root, "orca-home");
  mkdirSync(join(orcaHome, "config"), { recursive: true, mode: 0o700 });
  writeFileSync(
    join(orcaHome, "config", "config.toml"),
    `[front_gate]\nallowed_git_author_email = "${INT_NOREPLY_EMAIL}"\n`,
    { mode: 0o600 },
  );
  const server = await startServer({
    configOptions: {
      env: { ORCA_HOME: orcaHome, ORCA_PORT: "0", ORCA_BOARD_PRIVATE_GITLEAKS: ws.privateCfg },
      homeDir: "/home/virtual-pushed-commits-owner",
    },
    herdrClient: createLiveM2HerdrClient(),
    projectResolver: {
      resolveProject: () => Promise.resolve({ id: INT_PROJECT_ID, kind: "remote_repo", machineCode: null, name: "acme/demo" }),
      clearCache: () => undefined,
    },
    frontGatePorts: {
      githubCli: { execute: () => Promise.resolve({ ok: false, reason: "github_not_used_in_this_test" }) },
      researchLibrary: { execute: () => Promise.resolve({ ok: false, reason: "research_not_used_in_this_test" }) },
    },
  });
  cleanups.push(() => server.stop());
  server.frontGateStore.registerProjectRepo({
    projectId: INT_PROJECT_ID, githubRepo: GithubRepoSlugSchema.parse("acme/demo"),
    remoteUrl: ws.remoteBare, updatedAt: "2026-12-09T00:00:00.000Z",
  });
  return server;
}

function issueWorkerToken(server: RunningServer): string {
  return server.authService.issueCredential(
    { kind: "role", role: "worker", machineCode: "m2", projectId: INT_PROJECT_ID, workGroupId: "m2:wg-242", issueNumber: 242 },
    undefined,
    { origin: "restricted_role", boundAgentId: AgentIdSchema.parse("m2:t1"), isWorkerRole: true },
  ).token;
}

function commitThreeInARow(ws: TempGitWorkspace, branch: string): readonly string[] {
  gitIn(ws.aiRepo, ["checkout", "-b", branch]);
  for (const n of [1, 2, 3]) {
    writeFileSync(join(ws.aiRepo, `step-${String(n)}.ts`), `export const step${String(n)} = ${String(n)};\n`);
    gitIn(ws.aiRepo, ["add", `step-${String(n)}.ts`]);
    gitIn(ws.aiRepo, ["commit", "-m", `feat: step ${String(n)}`]);
  }
  return gitIn(ws.aiRepo, ["rev-list", "--reverse", `origin/main..refs/heads/${branch}`]).split("\n");
}

async function pushBundle(server: RunningServer, token: string, bundleBase64: string): Promise<{ status: number; outcome: unknown }> {
  const res = await fetch(`${server.baseUrl}/api/front-gate/push`, {
    method: "POST",
    headers: {
      [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION,
      [AUTHORIZATION_HEADER]: `Bearer ${token}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({ projectId: INT_PROJECT_ID, branch: BRANCH, source: { kind: "bundle", bundleBase64 } }),
  });
  const text = await res.text();
  const outcome = res.status === 200 ? parseJson(text, JsonObjSchema)["outcome"] : null;
  return { status: res.status, outcome };
}

function remoteBranchSha(ws: TempGitWorkspace): string | null {
  const sha = gitIn(ws.remoteBare, ["for-each-ref", "--format=%(objectname)", `refs/heads/${BRANCH}`]);
  return sha.length > 0 ? sha : null;
}

function recordedShas(dbFile: string): ReadonlySet<string> {
  const out = new Set<string>();
  for (const row of readFrontGatePushedCommitRows(dbFile)) {
    for (const v of Object.values(row)) if (typeof v === "string") out.add(v);
  }
  return out;
}

it("#242 打回① 第一次推送的登记一步写库失败后重推同一批提交：要么第一次整体报错且远端没更新，要么最终每个提交都登记上", async () => {
  const ws = initTempGitWorkspace();
  cleanups.push(() => { ws.removeRoot(); });
  const server = await startIsolatedServer(ws);
  const token = issueWorkerToken(server);
  const dbFile = server.config.paths.dbFile;
  const shas = commitThreeInARow(ws, BRANCH);
  expect(shas).toHaveLength(3);
  const bundleBase64 = ws.createBundleBase64([`origin/main..refs/heads/${BRANCH}`]);

  // 注入：登记那一步第一次抛错（写库失败），之后恢复正常。
  const store = server.frontGateStore;
  const realRecord = store.recordPushedCommits.bind(store);
  let failuresLeft = 1;
  store.recordPushedCommits = (records) => {
    if (failuresLeft > 0) {
      failuresLeft -= 1;
      throw new Error("injected: front_gate_pushed_commits write failed");
    }
    realRecord(records);
  };

  const first = await pushBundle(server, token, bundleBase64);
  expect(failuresLeft, "注入的写库失败应当被触发过（推送流程应调用登记）").toBe(0);

  if (first.status !== 200 && remoteBranchSha(ws) === null) return; // 通过条件 A

  // 通过条件 B：重推同一批提交，最终每个提交都在表里。
  await pushBundle(server, token, bundleBase64);
  const recorded = recordedShas(dbFile);
  expect(
    shas.filter((sha) => !recorded.has(sha)),
    `第一次推送：status=${String(first.status)} outcome=${String(first.outcome)}，远端分支=${remoteBranchSha(ws) ?? "无"}；重推后下列提交仍没登记`,
  ).toEqual([]);
});
