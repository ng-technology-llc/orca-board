// #242 验收预写：4a①。走前台现有的推送流程（裸仓库夹具 + 真 git + 真 gitleaks，后台在进程内起、ORCA_HOME 指向临时目录），
// 角色凭证经推送接口 POST /api/front-gate/push 推一个含 3 个连续提交的 bundle，然后直接读库：front_gate_pushed_commits 新增恰好 3 行，每行 SHA 与 noreply 标记精确对应。
// 不认列名怎么起：SHA 列按「哪一列的值恰好是这 3 个提交」认出来，noreply 标记列按列名含 noreply 认出来。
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
import {
  countFrontGatePushedCommitRows,
  readFrontGatePushedCommitRows,
} from "../adapters/front-gate/sqlite-pushed-commits-rows.integration-helper.ts";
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

/** 在 AI 仓库新开分支，连续提交 3 次（作者、提交者都是允许的 noreply 邮箱），返回从旧到新的 3 个 SHA。 */
function commitThreeInARow(ws: TempGitWorkspace, branch: string): readonly string[] {
  gitIn(ws.aiRepo, ["checkout", "-b", branch]);
  for (const n of [1, 2, 3]) {
    writeFileSync(join(ws.aiRepo, `step-${String(n)}.ts`), `export const step${String(n)} = ${String(n)};\n`);
    gitIn(ws.aiRepo, ["add", `step-${String(n)}.ts`]);
    gitIn(ws.aiRepo, ["commit", "-m", `feat: step ${String(n)}`]);
  }
  return gitIn(ws.aiRepo, ["rev-list", "--reverse", `origin/main..refs/heads/${branch}`]).split("\n");
}

function asFlag(value: unknown): boolean {
  if (value === 1 || value === 1n || value === true) return true;
  if (value === 0 || value === 0n || value === false) return false;
  throw new Error(`noreply 标记不是 0/1：${String(value)}`);
}

/** 按值认列：SHA 列 = 各行取值集合恰好等于这几个提交的那一列；noreply 列 = 列名含 noreply 的唯一一列。 */
function readShaAndNoreply(
  rows: ReadonlyArray<Record<string, unknown>>,
  expectedShas: readonly string[],
): ReadonlyMap<string, boolean> {
  const columns = Object.keys(rows[0] ?? {});
  const expectedSet = [...expectedShas].sort();
  const shaColumns = columns.filter((col) => {
    const values = rows.map((row) => row[col]).filter((v): v is string => typeof v === "string");
    return values.length === rows.length && values.sort().join(",") === expectedSet.join(",");
  });
  expect(shaColumns, `找不到恰好存着这 3 个提交 SHA 的列；现有列：${columns.join(", ")}`).toHaveLength(1);
  const noreplyColumns = columns.filter((col) => /noreply/iu.test(col));
  expect(noreplyColumns, `应恰有一列记 noreply 核验结果；现有列：${columns.join(", ")}`).toHaveLength(1);
  const shaCol = shaColumns[0] ?? "";
  const noreplyCol = noreplyColumns[0] ?? "";
  return new Map(rows.map((row) => [String(row[shaCol]), asFlag(row[noreplyCol])]));
}

it("#242 4a① 一次推送含 3 个连续提交的 bundle 后，front_gate_pushed_commits 新增恰好 3 行，每行 SHA 与 noreply 标记精确对应", async () => {
  const ws = initTempGitWorkspace();
  cleanups.push(() => { ws.removeRoot(); });
  const server = await startIsolatedServer(ws);
  const dbFile = server.config.paths.dbFile;
  const rowsBefore = countFrontGatePushedCommitRows(dbFile);

  const shas = commitThreeInARow(ws, "feat/three-in-a-row");
  expect(shas).toHaveLength(3);
  const res = await fetch(`${server.baseUrl}/api/front-gate/push`, {
    method: "POST",
    headers: {
      [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION,
      [AUTHORIZATION_HEADER]: `Bearer ${issueWorkerToken(server)}`,
      "content-type": "application/json",
    },
    body: JSON.stringify({
      projectId: INT_PROJECT_ID,
      branch: "feat/three-in-a-row",
      source: { kind: "bundle", bundleBase64: ws.createBundleBase64(["origin/main..refs/heads/feat/three-in-a-row"]) },
    }),
  });
  const json = parseJson(await res.text(), JsonObjSchema);
  expect({ status: res.status, outcome: json["outcome"], pushedCommitCount: json["pushedCommitCount"] }).toEqual({
    status: 200, outcome: "pushed", pushedCommitCount: 3,
  });
  expect(gitIn(ws.remoteBare, ["rev-parse", "refs/heads/feat/three-in-a-row"])).toBe(shas[2]);

  expect(countFrontGatePushedCommitRows(dbFile) - rowsBefore).toBe(3);
  const recorded = readShaAndNoreply(readFrontGatePushedCommitRows(dbFile), shas);
  expect(Object.fromEntries(recorded)).toEqual(Object.fromEntries(shas.map((sha) => [sha, true])));
});
