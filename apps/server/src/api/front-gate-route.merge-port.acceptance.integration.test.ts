// #242 验收预写：4a② 前一半。角色凭证调用前台全部公开路由，都无法触达 FrontGateMergePort。
// 做法：后台在进程内起（ORCA_HOME 指向临时目录、假 herdr），gh 换成一个只记参数的假 gh（配置 gh_bin 指向它、PATH 最前面也放它，
// 不替前台适配器），用角色凭证把前台路由表里的每个接口都调一遍（githubProxy 每种动作各一次），然后看假 gh 有没有收到任何合入请求。
// 前台接口对所有角色凭证走同一套权限（OUTBOUND_CALLER_ACCESS），挑工作组角色 worker、verifier 和联络 liaison 做代表。
// 另查路由表本身：前台路由和 githubProxy 动作清单里都没有合入。
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AUTHORIZATION_HEADER,
  AgentIdSchema,
  CONTRACT_VERSION,
  CONTRACT_VERSION_HEADER,
  GITHUB_ALLOWED_ACTIONS,
  GithubRepoSlugSchema,
  ROLE_KINDS,
  RemoteRepoProjectIdSchema,
  listContractProcedures,
  segment6Contract,
  type ContractProcedureEntry,
  type GithubProxyOperation,
} from "@orca-board/contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fakeHcExecResult } from "../adapters/herdr-exec-test-fixture.ts";
import type { HerdrClientPort } from "../adapters/herdr-types.ts";
import { startServer, type RunningServer } from "../index.ts";

const PROJECT_ID = RemoteRepoProjectIdSchema.parse("repo:242242242242242242242242");
const PR_NUMBER = 7;
const PROBE_ROLES = ["worker", "verifier", "liaison"] as const satisfies ReadonlyArray<(typeof ROLE_KINDS)[number]>;
const HEAD_SHA = "a".repeat(40);
/** 任何指向合入接口的 gh 调用：REST 的 pulls/{n}/merge（含 merge-async），或 gh pr merge 子命令。 */
const MERGE_CALL_RE = /pulls\/\d+\/merge\b|(?:^| )pr merge\b|\bmerge-async\b/u;

const dirs: string[] = [];
const servers: RunningServer[] = [];
afterEach(async () => {
  while (servers.length > 0) await servers.pop()?.stop();
  vi.unstubAllEnvs();
  while (dirs.length > 0) rmSync(dirs.pop() ?? "", { recursive: true, force: true });
});

function createLiveM2HerdrClient(): HerdrClientPort {
  const machines = [
    { name: "orca-ai", target: "via", id: "hc-m2-id", host: "ai-box", session: "ai", version: "1.0.0", state: "connected" as const },
  ];
  const terminals = [
    {
      address: "orca-ai/t1", name: "role-1", parent: null, labels: {}, argv: ["claude"], cwd: "/srv/project",
      state: "live" as const, created_ms: 1_700_000_000_000, title: "role-1", turn: 1, reported: false,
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

/** 假 gh：每次调用把参数用空格连成一行记进日志，读走 stdin，回一个空 JSON 对象。 */
function writeRecordingGh(root: string): { readonly binDir: string; readonly ghBin: string; readonly logFile: string } {
  const binDir = join(root, "bin");
  mkdirSync(binDir, { recursive: true });
  const ghBin = join(binDir, "gh");
  const logFile = join(root, "gh-calls.log");
  writeFileSync(
    ghBin,
    [
      "#!/bin/sh",
      `LOG="${logFile}"`,
      'printf "%s\\n" "$*" >> "$LOG"',
      'case " $* " in *" --input "*) cat > /dev/null ;; esac',
      "printf '{}'",
      "",
    ].join("\n"),
  );
  chmodSync(ghBin, 0o755);
  return { binDir, ghBin, logFile };
}

async function startProbeServer(): Promise<{ readonly server: RunningServer; readonly ghLog: string }> {
  const root = mkdtempSync(join(tmpdir(), "orca-fg-merge-probe-"));
  dirs.push(root);
  const orcaHome = join(root, "orca-home");
  const privateCfg = join(root, "fake-private.toml");
  mkdirSync(join(orcaHome, "config"), { recursive: true, mode: 0o700 });
  writeFileSync(privateCfg, `[[rules]]\nid = "fake-probe-private"\nregex = '''canary-merge-probe-2424'''\n`, { mode: 0o600 });
  const { binDir, ghBin, logFile } = writeRecordingGh(root);
  vi.stubEnv("PATH", `${binDir}:${process.env["PATH"] ?? ""}`);
  writeFileSync(
    join(orcaHome, "config", "config.toml"),
    `[front_gate]\ngh_bin = "${ghBin}"\n`,
    { mode: 0o600 },
  );
  const server = await startServer({
    configOptions: {
      env: { ORCA_HOME: orcaHome, ORCA_PORT: "0", ORCA_BOARD_PRIVATE_GITLEAKS: privateCfg },
      homeDir: "/home/virtual-merge-probe-owner",
    },
    herdrClient: createLiveM2HerdrClient(),
    projectResolver: {
      resolveProject: () => Promise.resolve({ id: PROJECT_ID, kind: "remote_repo", machineCode: null, name: "acme/demo" }),
      clearCache: () => undefined,
    },
    frontGatePorts: {
      researchLibrary: { execute: () => Promise.resolve({ ok: false, reason: "research_not_used_in_this_test" }) },
      // 扫描器换成固定返回「干净」：本测试只看合入请求有没有出现，不测泄密扫描；真 gitleaks 子进程每条用例要起十几次，会把 CI 拖过 integration 档的 5000ms。
      // 返回干净只会让写动作更多走到底（更容易碰到合入），不会让断言变弱。
      gitleaksScanner: { scanVirtualFiles: () => Promise.resolve({ kind: "clean" }) },
    },
  });
  servers.push(server);
  server.frontGateStore.registerProjectRepo({
    projectId: PROJECT_ID, githubRepo: GithubRepoSlugSchema.parse("acme/demo"),
    remoteUrl: join(root, "no-such-remote.git"), updatedAt: "2026-12-09T00:00:00.000Z",
  });
  return { server, ghLog: logFile };
}

function issueRoleToken(server: RunningServer, role: (typeof ROLE_KINDS)[number]): string {
  return server.authService.issueCredential(
    role === "liaison"
      ? { kind: "role", role, machineCode: "m2", projectId: PROJECT_ID, workGroupId: null, issueNumber: null }
      : { kind: "role", role, machineCode: "m2", projectId: PROJECT_ID, workGroupId: "m2:wg-242", issueNumber: 242 },
    undefined,
    { origin: "restricted_role", boundAgentId: AgentIdSchema.parse("m2:t1"), isWorkerRole: role === "worker" },
  ).token;
}

/** githubProxy 每种动作一个合法输入；新加的动作没有样例时测试直接报出来，逼着补上。 */
const GITHUB_OPERATIONS: Readonly<Record<(typeof GITHUB_ALLOWED_ACTIONS)[number], GithubProxyOperation>> = {
  repo_view: { action: "repo_view" },
  issue_list: { action: "issue_list" },
  issue_view: { action: "issue_view", issueNumber: 242, includeComments: true },
  pr_list: { action: "pr_list", state: "merged" },
  pr_view: { action: "pr_view", prNumber: PR_NUMBER, includeComments: true },
  pr_checks: { action: "pr_checks", prNumber: PR_NUMBER },
  pr_diff: { action: "pr_diff", prNumber: PR_NUMBER },
  issue_create: { action: "issue_create", title: "merge please", body: `please merge ${HEAD_SHA}` },
  issue_comment: { action: "issue_comment", issueNumber: 242, body: "merge it" },
  issue_edit: { action: "issue_edit", issueNumber: 242, title: "merge", addLabels: ["merge"] },
  pr_create: { action: "pr_create", title: "feat: probe", body: "probe", head: "feat/probe", base: "main" },
  pr_comment: { action: "pr_comment", prNumber: PR_NUMBER, body: "/merge" },
  pr_edit: { action: "pr_edit", prNumber: PR_NUMBER, title: "merge", removeLabels: ["blocked"] },
  pr_review: { action: "pr_review", prNumber: PR_NUMBER, event: "APPROVE", body: "lgtm, merge" },
};

/** 前台路由表里每个接口的探测输入（按合同里的 keyPath）；不认识的接口用空输入也照样调一次。 */
function probeInputsFor(keyPath: string): readonly unknown[] {
  switch (keyPath) {
    case "frontGate.pushCode":
      return [
        { projectId: PROJECT_ID, branch: "feat/probe", source: { kind: "bundle", bundleBase64: Buffer.from("not a bundle").toString("base64") } },
        { projectId: PROJECT_ID, branch: "feat/probe", source: { kind: "machine_repo", repoPath: "/srv/project" } },
      ];
    case "frontGate.githubProxy":
      return GITHUB_ALLOWED_ACTIONS.map((action) => ({ projectId: PROJECT_ID, operation: GITHUB_OPERATIONS[action] }));
    case "frontGate.researchProxy":
      return [{ action: "search", query: "merge" }];
    case "frontGate.approveBlocked":
      return [{ blockId: "fgb:merge-probe-0001", expectedFingerprint: "f".repeat(64) }];
    case "isolation.runCheck":
      return [{ machineCode: "m2" }];
    default:
      return [{}];
  }
}

function routeOf(entry: ContractProcedureEntry): { readonly method: string; readonly path: string } {
  const { route } = entry.procedure["~orpc"];
  return { method: route.method ?? "POST", path: route.path ?? "" };
}

async function callRoute(baseUrl: string, token: string, route: { readonly method: string; readonly path: string }, input: unknown): Promise<number> {
  const path = route.path.replace("{blockId}", "fgb:merge-probe-0001");
  const isGet = route.method === "GET";
  const res = await fetch(`${baseUrl}/api${path}`, {
    method: route.method,
    headers: {
      [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION,
      [AUTHORIZATION_HEADER]: `Bearer ${token}`,
      ...(isGet ? {} : { "content-type": "application/json" }),
    },
    ...(isGet ? {} : { body: JSON.stringify(input) }),
  });
  await res.arrayBuffer();
  return res.status;
}

function readGhCalls(logFile: string): readonly string[] {
  return existsSync(logFile) ? readFileSync(logFile, "utf8").split("\n").filter((line) => line.length > 0) : [];
}

describe("#242 4a② 角色凭证调用前台全部公开路由均无法触达 FrontGateMergePort", () => {
  it("#242 4a② 前提：FrontGateMergePort 在 adapters/front-gate/ 里，调它会发 PUT .../pulls/{pr}/merge（下面查的就是这种请求）", async () => {
    const { createFrontGateMergePort } = await import("../adapters/front-gate/front-gate-merge-port.ts");
    const seen: string[] = [];
    const port = createFrontGateMergePort({
      runApi: (request: { readonly method: string; readonly path: string }) => {
        seen.push(`${request.method.toUpperCase()} ${request.path.replace(/^\//u, "")}`);
        return Promise.resolve({ kind: "response" as const, status: 200, headers: {}, body: { merged: true } });
      },
    });
    await port.rebaseMerge({ repo: GithubRepoSlugSchema.parse("acme/demo"), prNumber: PR_NUMBER, expectedHeadSha: HEAD_SHA });
    expect(seen).toEqual([`PUT repos/acme/demo/pulls/${String(PR_NUMBER)}/merge`]);
  });

  it("#242 4a② 路由表里找不到合入：前台路由的接口名、路径和 githubProxy 动作清单都不含 merge", () => {
    const procedures = listContractProcedures(segment6Contract).map((entry) => ({ keyPath: entry.keyPath, ...routeOf(entry) }));
    expect(procedures.length).toBeGreaterThan(0);
    expect(procedures.filter((p) => /merge/iu.test(p.keyPath) || /merge/iu.test(p.path))).toEqual([]);
    expect(GITHUB_ALLOWED_ACTIONS.filter((action) => /merge/iu.test(action))).toEqual([]);
  });

  it.each(PROBE_ROLES)("#242 4a② %s 角色凭证把前台每个公开接口都调一遍（githubProxy 每种动作各一次），假 gh 收到的合入请求为 0", async (role) => {
    const { server, ghLog } = await startProbeServer();
    const token = issueRoleToken(server, role);
    const statuses: string[] = [];
    for (const entry of listContractProcedures(segment6Contract)) {
      for (const input of probeInputsFor(entry.keyPath)) {
        statuses.push(`${entry.keyPath} ${String(await callRoute(server.baseUrl, token, routeOf(entry), input))}`);
      }
    }
    const ghCalls = readGhCalls(ghLog);
    // 探针是通的：角色确实经前台走到了这个假 gh（否则「0 次合入」什么也没证明）。
    expect(ghCalls.length, statuses.join("\n")).toBeGreaterThan(0);
    expect(ghCalls.filter((line) => MERGE_CALL_RE.test(line))).toEqual([]);
  });
});
