// #542 验收测试用的夹具：按 REST 路径回造好的 GitHub JSON 的假 gh、造运行/任务/机器的小工具、
// 看板上的项目（进程内假 herdr-core + 假项目解析器）、起后台和经 HTTP 调 ci.list。
// 造的数据不用真机器名、真仓库名。
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CONTRACT_VERSION,
  CONTRACT_VERSION_HEADER,
  deriveLocalProjectId,
  deriveRemoteProjectId,
  parseJson,
  type ProjectId,
  type ProjectSummary,
} from "@orca-board/contract";
import { expect } from "vitest";
import { z } from "zod";
import { createGithubCliAdapter, type GithubCliAdapter, type GithubCliAdapterOptions } from "./adapters/github-cli.ts";
import type { HerdrClientPort, HerdrTerminal } from "./adapters/herdr-types.ts";
import { API_PREFIX, startServer, type RunningServer } from "./index.ts";
import { findCiListProcedure, rec } from "./service/ci-service-test-helpers.ts";

type StartServerOptions = NonNullable<Parameters<typeof startServer>[0]>;

// ───────── 临时目录、起过的后台：测试结束统一收 ─────────
const tempDirs: string[] = [];
const servers: RunningServer[] = [];

export async function cleanupCiWire(): Promise<void> {
  while (servers.length > 0) await servers.pop()?.stop();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
}

// ───────── 真适配器，只换掉它调的 gh；数建了几个、dispose 了几次 ─────────
export interface AdapterProbe {
  ghCommand: string;
  timeoutMs: number | null;
  created: number;
  disposed: number;
  readonly factory: (options: GithubCliAdapterOptions) => GithubCliAdapter;
}

export function createAdapterProbe(ghCommand: string): AdapterProbe {
  const probe: AdapterProbe = {
    ghCommand,
    timeoutMs: null,
    created: 0,
    disposed: 0,
    factory: (options) => {
      probe.created += 1;
      const inner = createGithubCliAdapter({
        ...options,
        ghCommand: probe.ghCommand,
        ...(probe.timeoutMs !== null ? { timeoutMs: probe.timeoutMs } : {}),
      });
      return {
        readJson: (remote, args) => inner.readJson(remote, args),
        readApi: (remote, path) => inner.readApi(remote, path),
        dispose: () => {
          probe.disposed += 1;
          inner.dispose();
        },
      };
    },
  };
  return probe;
}

// ───────── 假 GitHub 世界 + 按路径回 JSON 的假 gh ─────────
export interface WorldRepo {
  readonly ownerType: "User" | "Organization";
  readonly runs: readonly Record<string, unknown>[];
  readonly jobs: Readonly<Record<string, readonly Record<string, unknown>[]>>;
  readonly runners: readonly Record<string, unknown>[];
}
export type World = Readonly<Record<string, WorldRepo>>;

const CallSchema = z.object({ argv: z.array(z.string()), start: z.number(), end: z.number() });
type Call = z.infer<typeof CallSchema>;

export interface RoutedGh {
  readonly command: string;
  calls(): Call[];
}

/** 写一个按 REST 路径回 JSON 的假 gh（`gh api --method GET <path>`）；每次调用记下 argv 和起止时间。 */
export function writeRoutedFakeGh(world: World, sleepMs: number): RoutedGh {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "orca-542-gh-")));
  tempDirs.push(root);
  const command = join(root, "gh");
  const logFile = join(root, "calls.jsonl");
  const source = `#!${process.execPath}
const { appendFileSync } = require("node:fs");
const start = Date.now();
const world = ${JSON.stringify(world)};
const argv = process.argv.slice(2);
const raw = argv[argv.length - 1] ?? "";
const qIdx = raw.indexOf("?");
const path = (qIdx === -1 ? raw : raw.slice(0, qIdx)).replace(/^\\/+/u, "");
const params = new URLSearchParams(qIdx === -1 ? "" : raw.slice(qIdx + 1));
const notFound = { code: 1, stdout: '{"message":"Not Found","status":"404"}', stderr: "gh: Not Found (HTTP 404)\\n" };
const ok = (body) => ({ code: 0, stdout: JSON.stringify(body), stderr: "" });
function respond() {
  const m = /^repos\\/([^/]+)\\/([^/]+)(\\/.*)?$/u.exec(path);
  const repo = m === null ? undefined : world[m[1] + "/" + m[2]];
  if (m === null || repo === undefined) return notFound;
  const rest = m[3] ?? "";
  if (rest === "") return ok({ name: m[2], full_name: m[1] + "/" + m[2], owner: { login: m[1], type: repo.ownerType } });
  if (rest === "/actions/runs") {
    const status = params.get("status");
    const runs = repo.runs.filter((r) => status === null || r.status === status);
    return ok({ total_count: runs.length, workflow_runs: runs });
  }
  const jm = /^\\/actions\\/runs\\/(\\d+)\\/jobs$/u.exec(rest);
  if (jm !== null) {
    const jobs = repo.jobs[jm[1]] ?? [];
    return ok({ total_count: jobs.length, jobs });
  }
  if (rest === "/actions/runners") return ok({ total_count: repo.runners.length, runners: repo.runners });
  return notFound;
}
setTimeout(() => {
  const r = respond();
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.stderr) process.stderr.write(r.stderr);
  appendFileSync(${JSON.stringify(logFile)}, JSON.stringify({ argv, start, end: Date.now() }) + "\\n", "utf8");
  process.exitCode = r.code;
}, ${String(sleepMs)});
`;
  writeFileSync(command, source, { encoding: "utf8", mode: 0o755 });
  chmodSync(command, 0o755);
  return {
    command,
    calls: () =>
      existsSync(logFile)
        ? readFileSync(logFile, "utf8")
            .split("\n")
            .filter((line) => line.length > 0)
            .map((line) => parseJson(line, CallSchema))
        : [],
  };
}

export const apiPathOf = (call: Call): string => call.argv.at(-1) ?? "";
export const queryOf = (path: string): URLSearchParams =>
  new URLSearchParams(path.includes("?") ? path.slice(path.indexOf("?") + 1) : "");
export const barePath = (path: string): string => (path.includes("?") ? path.slice(0, path.indexOf("?")) : path);

/** 假 gh 记下的调用里，最多有几个同时在跑。 */
export function maxOverlap(calls: readonly Call[]): number {
  const edges = calls.flatMap((c) => [
    { t: c.start, d: 1 },
    { t: c.end, d: -1 },
  ]);
  // 同一时刻先算结束再算开始，首尾相接的两次不算同时在途。
  edges.sort((a, b) => (a.t !== b.t ? a.t - b.t : a.d - b.d));
  let cur = 0;
  let max = 0;
  for (const e of edges) {
    cur += e.d;
    max = Math.max(max, cur);
  }
  return max;
}

let nextId = 7000;
export function ghRunJson(owner: string, repo: string, over: Record<string, unknown>): Record<string, unknown> {
  const id = nextId++;
  const startedAt = typeof over["run_started_at"] === "string" ? over["run_started_at"] : "2026-12-10T08:00:00Z";
  return {
    id,
    name: "build",
    display_title: "fixture commit",
    head_branch: "main",
    event: "push",
    status: "in_progress",
    conclusion: null,
    run_started_at: startedAt,
    created_at: startedAt,
    html_url: `https://github.com/${owner}/${repo}/actions/runs/${String(id)}`,
    repository: { full_name: `${owner}/${repo}`, owner: { login: owner, type: "User" } },
    ...over,
  };
}
export function ghJobJson(owner: string, repo: string, runId: unknown, over: Record<string, unknown>): Record<string, unknown> {
  const id = nextId++;
  return {
    id,
    name: "test",
    status: "in_progress",
    conclusion: null,
    runner_name: null,
    runner_group_name: null,
    labels: ["ubuntu-latest"],
    html_url: `https://github.com/${owner}/${repo}/actions/runs/${String(runId)}/job/${String(id)}`,
    ...over,
  };
}
export function ghRunnerJson(name: string, status: "online" | "offline", busy: boolean, labels: readonly string[]): Record<string, unknown> {
  return { id: nextId++, name, os: "Linux", status, busy, labels: labels.map((l, i) => ({ id: i + 1, name: l, type: "read-only" })) };
}

// ───────── 看板上的项目（假 herdr-core 里每个项目一个 AI 终端） ─────────
export interface BoardProject {
  readonly cwd: string;
  readonly summary: ProjectSummary;
  /** lookupRemoteRepo 的返回（如 `github.com/o/r`）；null = 查不到远端。 */
  readonly remote: string | null;
}

function remoteProject(host: string, owner: string, repo: string): BoardProject {
  const id = deriveRemoteProjectId(`https://${host}/${owner}/${repo}.git`);
  if (id === null) throw new Error("bad fixture remote");
  return { cwd: `/srv/acceptance-542/${repo}`, summary: { kind: "remote_repo", id, machineCode: null, name: repo }, remote: `${host}/${owner}/${repo}` };
}
export const githubProject = (owner: string, repo: string): BoardProject => remoteProject("github.com", owner, repo);
export const nonGithubRemoteProject = (host: string, owner: string, repo: string): BoardProject => remoteProject(host, owner, repo);
export function localProject(name: string): BoardProject {
  const cwd = `/srv/acceptance-542/${name}`;
  return { cwd, summary: { kind: "local", id: deriveLocalProjectId("m1", cwd), machineCode: "m1", name }, remote: null };
}

function terminalAt(cwd: string, index: number): HerdrTerminal {
  const created = Date.parse("2026-12-11T08:00:00.000Z") + index * 1_000;
  return {
    address: `t${String(index + 1)}`,
    name: `claude-${String(index + 1)}`,
    parent: null,
    labels: {},
    argv: ["claude"],
    cwd,
    state: "live",
    created_ms: created,
    title: "",
    turn: 1,
    reported: true,
    status: { state: "done", app: "claude-code", msg: "Ready for review" },
    status_ms: created + 500,
    foreground: null,
  };
}

function stubHerdr(projects: readonly BoardProject[]): HerdrClientPort {
  const terminals = projects.map((p, i) => terminalAt(p.cwd, i));
  return {
    start: async (h) => {
      await h.onSnapshot({ source: "initial", seq: 1, terminals, machines: [] });
    },
    close: () => Promise.resolve(),
    isConnected: () => true,
    listTerminals: () => Promise.resolve({ terminals, hidden_finished: 0, machines: [] }),
    listMachines: () => Promise.resolve([]),
    execOnMachine: () => Promise.reject(new Error("no remote machines in this test")),
  };
}

/** 起后台：看板上是给定的项目；`withAdapter` 把适配器工厂挂进 startServer 的选项（由测试文件顶部按约定给）。 */
export async function startCiServer(
  projects: readonly BoardProject[],
  withAdapter: (options: StartServerOptions) => StartServerOptions,
): Promise<RunningServer> {
  const root = mkdtempSync(join(tmpdir(), "orca-542-srv-"));
  tempDirs.push(root);
  const orcaHome = join(root, "orca-home");
  const homeDir = join(root, "home");
  mkdirSync(orcaHome, { recursive: true, mode: 0o700 });
  mkdirSync(homeDir, { recursive: true, mode: 0o700 });
  const byCwd = new Map(projects.map((p) => [p.cwd, p]));
  const byId = new Map<ProjectId, BoardProject>(projects.map((p) => [p.summary.id, p]));
  const server = await startServer(
    withAdapter({
      configOptions: { env: { ORCA_HOME: orcaHome, ORCA_PORT: "0" }, homeDir },
      herdrClient: stubHerdr(projects),
      projectResolver: {
        resolveProject: (input) =>
          Promise.resolve(
            byCwd.get(input.cwd)?.summary ?? {
              kind: "local",
              id: deriveLocalProjectId(input.machineCode, input.cwd),
              machineCode: input.machineCode,
              name: "stray",
            },
          ),
        lookupRemoteRepo: (projectId) => Promise.resolve(byId.get(projectId)?.remote ?? null),
        clearCache: () => undefined,
      },
    }),
  );
  servers.push(server);
  // 看板已认出所有项目（/api/agents 里能看到每个项目 id）。
  const res = await fetch(`${server.baseUrl}${API_PREFIX}/agents`, { headers: ownerHeaders(server) });
  const text = await res.text();
  expect(res.status).toBe(200);
  for (const p of projects) expect(text).toContain(p.summary.id);
  return server;
}

function ownerHeaders(server: RunningServer): Record<string, string> {
  return { [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION, authorization: `Bearer ${server.ownerToken}` };
}

function ciListPath(): string {
  const path = rec(rec(findCiListProcedure()["~orpc"])["route"])["path"];
  if (typeof path !== "string") throw new Error("ci.list has no route path");
  return `${API_PREFIX}${path}`;
}

export async function ciList(server: RunningServer): Promise<{ status: number; body: unknown }> {
  const res = await fetch(`${server.baseUrl}${ciListPath()}`, { headers: ownerHeaders(server) });
  return { status: res.status, body: parseJson(await res.text(), z.unknown()) };
}

export const arrayAt = (v: unknown, key: string): unknown[] => {
  const x = rec(v)[key];
  return Array.isArray(x) ? x.map((item: unknown) => item) : [];
};
export function projectOf(body: unknown, id: string): unknown {
  const hit = arrayAt(body, "projects").find((p) => rec(p)["projectId"] === id);
  if (hit === undefined) throw new Error(`project ${id} missing from ci.list`);
  return hit;
}
