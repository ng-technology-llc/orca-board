import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { CONTRACT_VERSION, CONTRACT_VERSION_HEADER, parseJson } from "@orca-board/contract";
import { vi } from "vitest";
import { z } from "zod";
import type { SessionLocatorPort } from "./adapters/conversation-types.ts";
import { writeBehavior, writeFakeAgy, writeFakeClaude, writeFakeHc } from "./agent-slash-commands-fakes-test-fixture.ts";
import { listAgentIds, terminalRecord } from "./agent-slash-commands-test-fixture.ts";
import { API_PREFIX, startServer, type RunningServer } from "./index.ts";

// #514 acceptance fixture: one isolated backend (ORCA_HOME, HC_SESSION and XDG paths in a temporary folder) over the
// fake herdr-core from #449, with real git repositories built in the same temporary folder.
//
// - `git` on PATH is a recording wrapper: it notes every start (arguments, working folder) and then runs the real git,
//   so the tests can count listings whether the backend runs git itself or through herdr-core's exec (the fake
//   herdr-core really runs the program here, for the remote machine too). In mode `hang` it never answers a
//   `ls-files` / `--show-toplevel` call; in mode `missing` there is no git anywhere on PATH.
// - fake `claude` / `agy` stay first on PATH and every PATH folder holding a real one is left out, so no AI starts.

export const BOX2 = "box2";
const HOME_DIR = "/home/example";
const PROBE_LOG_NAME = "fake-claude-runs.jsonl";

export interface RepoSpec {
  /** Files written and committed (paths with `/`). */
  readonly committed: readonly string[];
  /** Files written but never added. */
  readonly untracked?: readonly string[];
  /** Lines of the committed `.gitignore`. */
  readonly ignoreRules?: readonly string[];
  /** Files written that the rules ignore. */
  readonly ignored?: readonly string[];
}

interface TerminalSpec {
  readonly name: string;
  readonly provider: "claude" | "agy";
  /** Working folder relative to the sandbox `work` folder (a repo name, a path inside one, or a plain folder). */
  readonly cwd: string;
  readonly machine?: typeof BOX2;
}

type GitMode = "real" | "hang" | "missing";

interface GitBehavior {
  readonly mode: Exclude<GitMode, "missing">;
  /** How long a `ls-files` call waits before running (mode `real`). */
  readonly delayMs?: number;
}

export interface FilesEnvOptions {
  readonly repos: Readonly<Record<string, RepoSpec>>;
  readonly terminals: readonly TerminalSpec[];
  readonly git?: GitMode;
  readonly gitDelayMs?: number;
  readonly box2State?: "connected" | "unreachable";
}

interface FilesRequest {
  readonly query?: string;
  readonly limit?: number;
  readonly refresh?: boolean;
  readonly token?: string;
}

export interface FilesReply {
  readonly status: number;
  readonly body: unknown;
  readonly elapsedMs: number;
}

export interface GitRun {
  readonly argv: readonly string[];
  readonly cwd: string;
}

export interface ExecCall {
  readonly on: string | null;
  readonly argv: readonly string[];
  readonly cwd: string | null;
  readonly timeout: number | null;
}

export interface FilesEnv {
  readonly server: RunningServer;
  /** Absolute path of `work/<relative>`. */
  dirOf(relative: string): string;
  agentId(name: string): string;
  listFiles(agentId: string, request?: FilesRequest): Promise<FilesReply>;
  gitRuns(): readonly GitRun[];
  execCalls(): readonly ExecCall[];
  aiStarts(): number;
}

const EMPTY_SESSIONS: SessionLocatorPort = { locate: () => Promise.resolve({ kind: "empty" }) };
const GitRunSchema = z.object({ argv: z.array(z.string()), cwd: z.string() });
const ExecLineSchema = z.object({
  on: z.string().nullable(), argv: z.array(z.string()), cwd: z.string().nullable(), timeout: z.number().nullable().optional(),
});

const GIT_WRAPPER_SOURCE = String.raw`#!__NODE__
import { spawnSync } from "node:child_process";
import { appendFileSync, readFileSync } from "node:fs";
const args = process.argv.slice(2);
appendFileSync(__LOG__, JSON.stringify({ argv: args, cwd: process.cwd() }) + "\n");
const behavior = JSON.parse(readFileSync(__BEHAVIOR__, "utf8"));
const listing = args.includes("ls-files") || args.includes("--show-toplevel");
if (behavior.mode === "hang" && listing) {
  setTimeout(() => process.exit(0), 60000);
} else {
  if (args.includes("ls-files") && (behavior.delayMs ?? 0) > 0) {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, behavior.delayMs);
  }
  const result = spawnSync(__REAL_GIT__, args, { stdio: "inherit" });
  process.exit(result.status ?? 1);
}
`;

function readLines<T>(file: string, schema: z.ZodType<T>): T[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8").split("\n").filter((line) => line.trim() !== "").map((line) => parseJson(line, schema));
}

function realGitPath(): string {
  return execFileSync("/bin/sh", ["-c", "command -v git"], { encoding: "utf8" }).trim();
}

const REPO_GIT_ENV = {
  GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "orca-test", GIT_COMMITTER_NAME: "orca-test", GIT_AUTHOR_EMAIL: "", GIT_COMMITTER_EMAIL: "",
};

function runRealGit(gitBin: string, cwd: string, args: readonly string[]): void {
  execFileSync(gitBin, args, { cwd, env: { ...process.env, ...REPO_GIT_ENV }, stdio: ["ignore", "pipe", "pipe"] });
}

function writeTextFile(root: string, relative: string): void {
  const file = join(root, relative);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${relative}\n`, "utf8");
}

function buildRepo(gitBin: string, dir: string, spec: RepoSpec): void {
  mkdirSync(dir, { recursive: true });
  runRealGit(gitBin, dir, ["init", "-q"]);
  const rules = spec.ignoreRules ?? [];
  if (rules.length > 0) writeFileSync(join(dir, ".gitignore"), `${rules.join("\n")}\n`, "utf8");
  for (const file of spec.committed) writeTextFile(dir, file);
  runRealGit(gitBin, dir, ["add", "-A"]);
  runRealGit(gitBin, dir, ["commit", "-q", "--allow-empty", "-m", "fixture"]);
  for (const file of spec.untracked ?? []) writeTextFile(dir, file);
  for (const file of spec.ignored ?? []) writeTextFile(dir, file);
}

/** PATH with the fake bin folder first, without folders holding a real `claude` / `agy` (or any `git`, when missing). */
function isolatedPath(fakeBinDir: string, dropGit: boolean): string {
  const kept = (process.env["PATH"] ?? "").split(delimiter).filter(
    (dir) => dir !== "" && !existsSync(join(dir, "claude")) && !existsSync(join(dir, "agy")) && !(dropGit && existsSync(join(dir, "git"))),
  );
  return [fakeBinDir, ...kept].join(delimiter);
}

async function requestFiles(server: RunningServer, agentId: string, request: FilesRequest): Promise<FilesReply> {
  const params = new URLSearchParams();
  if (request.query !== undefined) params.set("query", request.query);
  if (request.limit !== undefined) params.set("limit", String(request.limit));
  if (request.refresh === true) params.set("refresh", "true");
  const search = params.size > 0 ? `?${params.toString()}` : "";
  const started = performance.now();
  const res = await fetch(`${server.baseUrl}${API_PREFIX}/agents/${encodeURIComponent(agentId)}/files${search}`, {
    headers: { [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION, authorization: `Bearer ${request.token ?? server.ownerToken}` },
  });
  const text = await res.text();
  const elapsedMs = performance.now() - started;
  const isJson = (res.headers.get("content-type") ?? "").includes("json");
  return { status: res.status, body: isJson ? parseJson(text, z.unknown()) : text, elapsedMs };
}

interface Sandbox {
  readonly work: string;
  readonly runLog: string;
  readonly gitLog: string;
  readonly execLog: string;
  readonly path: string;
  readonly serverEnv: Readonly<Record<string, string>>;
}

function writeGitWrapper(root: string, binDir: string, gitBin: string, gitLog: string, behavior: GitBehavior): void {
  const behaviorFile = join(root, "git-behavior.json");
  writeFileSync(behaviorFile, JSON.stringify(behavior), "utf8");
  const source = GIT_WRAPPER_SOURCE.replaceAll("__NODE__", () => process.execPath)
    .replaceAll("__LOG__", () => JSON.stringify(gitLog))
    .replaceAll("__BEHAVIOR__", () => JSON.stringify(behaviorFile))
    .replaceAll("__REAL_GIT__", () => JSON.stringify(gitBin));
  writeFileSync(join(binDir, "git"), source, { encoding: "utf8", mode: 0o755 });
  chmodSync(join(binDir, "git"), 0o755);
}

function prepareSandbox(root: string, options: FilesEnvOptions, nowMs: number): Sandbox {
  const gitBin = realGitPath();
  const binDir = join(root, "bin");
  mkdirSync(binDir);
  const work = join(root, "work");
  for (const [name, spec] of Object.entries(options.repos)) buildRepo(gitBin, join(work, name), spec);
  const sandbox = {
    work, runLog: join(root, PROBE_LOG_NAME), gitLog: join(root, "git-runs.jsonl"), execLog: join(root, "exec-calls.jsonl"),
  };
  const claudeBehavior = join(root, "claude-behavior.json");
  writeBehavior(claudeBehavior, { mode: "hang" });
  writeFakeClaude(join(binDir, "claude"), sandbox.runLog, claudeBehavior);
  writeFakeAgy(join(binDir, "agy"), sandbox.runLog);
  const gitMode = options.git ?? "real";
  if (gitMode !== "missing") {
    writeGitWrapper(root, binDir, gitBin, sandbox.gitLog, { mode: gitMode, ...(options.gitDelayMs === undefined ? {} : { delayMs: options.gitDelayMs }) });
  }
  const terminals = options.terminals.map((spec, index) => {
    const cwd = join(work, spec.cwd);
    mkdirSync(cwd, { recursive: true });
    return terminalRecord({ ...spec, dir: spec.cwd }, index, cwd, nowMs - 60_000);
  });
  const machines = options.terminals.some((spec) => spec.machine === BOX2)
    ? [{ name: BOX2, target: "ssh", id: "box2-core-514", host: "box2.invalid", session: "box2", version: "0.1.23", state: options.box2State ?? "connected" }]
    : [];
  const hcBin = join(root, "fake-hc-514");
  writeFakeHc(hcBin, { coreName: "files-514-here", terminals, machines, execLog: sandbox.execLog });
  const path = isolatedPath(binDir, gitMode === "missing");
  const serverEnv = {
    ORCA_HOME: join(root, "orca-home"), ORCA_PORT: "0", ORCA_HC_BIN: hcBin, HC_SESSION: "orca-files-514",
    XDG_RUNTIME_DIR: join(root, "xdg-runtime"), XDG_DATA_HOME: join(root, "xdg-data"), PATH: path,
  };
  return { ...sandbox, path, serverEnv };
}

/** Runs `body` against a fresh isolated backend built from `options`, then stops it and removes the sandbox. */
export async function withFilesEnv(options: FilesEnvOptions, body: (env: FilesEnv) => Promise<void>): Promise<void> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "orca-files-514-")));
  const nowMs = Date.now();
  try {
    const sandbox = prepareSandbox(root, options, nowMs);
    vi.stubEnv("PATH", sandbox.path);
    const server = await startServer({
      configOptions: { env: sandbox.serverEnv, homeDir: HOME_DIR }, sessionLocator: EMPTY_SESSIONS, now: () => new Date(nowMs),
    });
    try {
      const ids = await listAgentIds(server, options.terminals.map((spec) => spec.name));
      await body({
        server,
        dirOf: (relative) => join(sandbox.work, relative),
        agentId: (name) => ids.get(name) ?? `missing:${name}`,
        listFiles: (agentId, request = {}) => requestFiles(server, agentId, request),
        gitRuns: () => readLines(sandbox.gitLog, GitRunSchema),
        execCalls: () => readLines(sandbox.execLog, ExecLineSchema).map((call) => ({ ...call, timeout: call.timeout ?? null })),
        aiStarts: () => readLines(sandbox.runLog, z.unknown()).length,
      });
    } finally {
      await server.stop();
    }
  } finally {
    vi.unstubAllEnvs();
    rmSync(root, { recursive: true, force: true });
  }
}
