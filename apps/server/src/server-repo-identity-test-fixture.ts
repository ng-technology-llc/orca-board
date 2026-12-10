import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONTRACT_VERSION, CONTRACT_VERSION_HEADER, ListAgentsOutputSchema, parseJson } from "@orca-board/contract";
import { expect, vi } from "vitest";
import { API_PREFIX, startServer, type RunningServer } from "./index.ts";
import type { SessionLocatorPort } from "./adapters/conversation-types.ts";
import { fakeHcExecWireResult } from "./adapters/herdr-exec-test-fixture.ts";

// #433 fixture: real git repositories built in a temporary folder, AI terminals placed in them through a fake
// herdr-core, and the backend's grouping read back from `/api/agents`.
//
// The remote machine `box2` keeps its repositories in `box2Disk` on this disk, but box2 itself sees them under
// `box2View`, a path that does not exist on this machine. The fake `machine.exec` runs the command here and
// translates paths both ways (arguments and working folder: view -> disk; output: disk -> view), so box2's
// repositories can only be resolved by running commands on box2 through `machine.exec`.

export const BOX2 = "box2";

const EMPTY_SESSIONS: SessionLocatorPort = { locate: () => Promise.resolve({ kind: "empty" }) };
const CREATED_MS = Date.parse("2026-12-10T08:00:00.000Z");
const BOX2_MACHINE = {
  name: BOX2, target: "ssh", id: "box2-core-id", host: "box2.invalid", session: "box2-session", version: "0.1.23", state: "connected",
};

export interface RepoSandbox {
  /** Temporary root; everything of one test lives below it. */
  readonly root: string;
  /** Where this machine's repositories go (a real path). */
  readonly here: string;
  /** Where box2's repositories go on this disk (a real path). box2 sees this folder as `box2View`. */
  readonly box2Disk: string;
  /** The same folder as box2 sees it; it does not exist on this machine. */
  readonly box2View: string;
}

const sandboxes: RepoSandbox[] = [];

/** A fresh temporary sandbox; `disposeSandboxes` removes it. */
export function createSandbox(): RepoSandbox {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "orca-repo-identity-")));
  // Nesting rules (criterion 3) would pull every fixture repo into an enclosing repository, so refuse to run inside one.
  if (spawnSync("git", ["-C", root, "rev-parse", "--git-dir"], { env: gitEnv(), stdio: "ignore" }).status === 0) {
    throw new Error("the temporary folder lies inside a git repository; point TMPDIR elsewhere");
  }
  const here = join(root, "here");
  const box2Disk = join(root, "box2-disk");
  mkdirSync(here);
  mkdirSync(box2Disk);
  const sandbox = { root, here, box2Disk, box2View: join(root, "box2-view") };
  sandboxes.push(sandbox);
  return sandbox;
}

export function disposeSandboxes(): void {
  for (const sandbox of sandboxes.splice(0)) rmSync(sandbox.root, { recursive: true, force: true });
}

const GIT_IDENTITY = {
  GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fixture@example.com",
  GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fixture@example.com",
};

function gitEnv(): NodeJS.ProcessEnv {
  return { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))), ...GIT_IDENTITY };
}

/** Runs git in `cwd` with a throwaway identity; returns trimmed stdout. */
function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, { cwd, env: gitEnv(), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

export interface RepoOptions {
  /** The `origin` remote URL; no remote when left out. */
  readonly origin?: string;
  /** Lines of the repo's `.gitignore` (written, not committed). */
  readonly ignored?: readonly string[];
}

/** `git init` at `dir` (created if missing) with one empty commit, plus an untracked subfolder `src/deep`. Returns `dir`. */
export function makeRepo(dir: string, options: RepoOptions = {}): string {
  mkdirSync(dir, { recursive: true });
  git(dir, ["init", "-q"]);
  if (options.ignored !== undefined) {
    writeFileSync(join(dir, ".gitignore"), options.ignored.map((line) => `${line}\n`).join(""), "utf8");
  }
  git(dir, ["commit", "-q", "--allow-empty", "-m", "init"]);
  if (options.origin !== undefined) git(dir, ["remote", "add", "origin", options.origin]);
  mkdirSync(join(dir, "src", "deep"), { recursive: true });
  return dir;
}

/** `git clone <source> <dest>`; `source` is a path or a URL. Returns `dest`. */
export function cloneRepo(source: string, dest: string): string {
  git(tmpdir(), ["clone", "-q", source, dest]);
  mkdirSync(join(dest, "src", "deep"), { recursive: true });
  return dest;
}

/** `git worktree add` of `repo` at `dest` on a new branch. Returns `dest`. */
export function addWorktree(repo: string, dest: string, branch: string): string {
  git(repo, ["worktree", "add", "-q", "-b", branch, dest]);
  return dest;
}

/** An AI terminal (Claude Code, idle) opened at `cwd`, on this machine or on box2 (`cwd` then lies under `box2Disk`). */
export interface TerminalAt {
  readonly name: string;
  readonly cwd: string;
  readonly machine?: typeof BOX2;
}

function terminalCwd(sandbox: RepoSandbox, spec: TerminalAt): string {
  if (spec.machine !== BOX2) return spec.cwd;
  if (!spec.cwd.startsWith(`${sandbox.box2Disk}/`)) throw new Error(`box2 terminal ${spec.name} must sit under box2Disk`);
  return `${sandbox.box2View}${spec.cwd.slice(sandbox.box2Disk.length)}`;
}

function hcRecord(sandbox: RepoSandbox, spec: TerminalAt, index: number): Record<string, unknown> {
  const cwd = terminalCwd(sandbox, spec);
  const created = CREATED_MS + index * 1_000;
  return {
    address: spec.machine === BOX2 ? `${BOX2}/r${String(index + 1)}` : `t${String(index + 1)}`,
    name: spec.name, labels: {}, parent: null, cwd, state: "live", created_ms: created, status_ms: created + 500,
    title: "", pid: 7_000 + index, argv: ["claude"], foreground: { pid: 7_500 + index, name: "claude", argv: ["claude"], cwd },
    turn: 1, reported: true, status: { state: "idle", app: "claude-code" },
  };
}

function fakeHcSource(sandbox: RepoSandbox, terminals: readonly TerminalAt[]): string {
  const records = terminals.map((spec, index) => hcRecord(sandbox, spec, index));
  const machines = terminals.some((spec) => spec.machine === BOX2) ? [BOX2_MACHINE] : [];
  return `#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
if (process.argv[2] !== "connect") { process.stderr.write("fake hc (#433): only connect\\n"); process.exit(2); }
const terminals = ${JSON.stringify(records)};
const machines = ${JSON.stringify(machines)};
const DISK = ${JSON.stringify(sandbox.box2Disk)};
const VIEW = ${JSON.stringify(sandbox.box2View)};
const base = ${JSON.stringify(fakeHcExecWireResult())};
const toDisk = (text) => String(text).split(VIEW).join(DISK);
const toView = (text) => String(text).split(DISK).join(VIEW);
const b64 = (text) => Buffer.from(text, "utf8").toString("base64");
const result = (code, stdout, stderr) => ({ ...base, code, stdout: b64(toView(stdout)), stderr: b64(toView(stderr)) });
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
function exec(params) {
  const argv = (params.argv ?? []).map(toDisk);
  const cwd = toDisk(typeof params.cwd === "string" ? params.cwd : DISK);
  if (!existsSync(cwd)) return result(1, "", "cd: " + cwd + ": No such file or directory\\n");
  const input = typeof params.input === "string" ? Buffer.from(params.input, "base64") : undefined;
  const run = spawnSync(argv[0], argv.slice(1), { cwd, env, input, encoding: "utf8", timeout: (params.timeout ?? 5) * 1000 });
  if (run.error !== undefined) return result(127, "", String(run.error.message));
  return result(run.status, run.stdout, run.stderr);
}
const answers = {
  "hello": () => ({ core: { id: "repo-identity-433-core", name: "repo-identity-433" }, version: "0.1.23" }),
  "events.subscribe": () => ({ seq: 1, terminals }),
  "terminal.list": () => ({ terminals, hidden_finished: 0, machines }),
  "machine.list": () => ({ machines }),
  "machine.exec": (params) => params.on === ${JSON.stringify(BOX2)} ? exec(params) : null,
};
createInterface({ input: process.stdin }).on("line", (line) => {
  if (line.trim() === "") return;
  const request = JSON.parse(line);
  const answer = answers[request.method];
  const value = answer === undefined ? null : answer(request.params ?? {});
  const reply = value === null
    ? { jsonrpc: "2.0", id: request.id, error: { code: -32000, message: "not_found", data: { kind: "not_found" } } }
    : { jsonrpc: "2.0", id: request.id, result: value };
  process.stdout.write(JSON.stringify(reply) + "\\n");
});
`;
}

/** One project group as the board lists it, with the names of every terminal in it. */
export interface BoardGroup {
  readonly kind: string;
  readonly id: string;
  readonly name: string;
  readonly members: readonly string[];
}

async function listGroups(server: RunningServer): Promise<readonly BoardGroup[]> {
  const res = await fetch(`${server.baseUrl}${API_PREFIX}/agents`, {
    headers: { [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION, authorization: `Bearer ${server.ownerToken}` },
  });
  expect(res.status).toBe(200);
  const listed = parseJson(await res.text(), ListAgentsOutputSchema);
  return listed.projects.map((project) => ({
    kind: project.kind, id: project.id, name: project.name,
    members: [...project.agents, ...(project.terminals ?? [])].map((item) => item.name).sort(),
  }));
}

let runCount = 0;

/** Starts a backend on a fresh ORCA_HOME against a fake herdr-core holding `terminals`; returns its groups once every terminal is listed. */
export async function boardGroups(sandbox: RepoSandbox, terminals: readonly TerminalAt[]): Promise<readonly BoardGroup[]> {
  runCount += 1;
  const runDir = join(sandbox.root, `run-${String(runCount)}`);
  mkdirSync(runDir);
  const hcBin = join(runDir, "fake-hc-433");
  writeFileSync(hcBin, fakeHcSource(sandbox, terminals), { encoding: "utf8", mode: 0o755 });
  chmodSync(hcBin, 0o755);
  const env = {
    ORCA_HOME: join(runDir, "orca-home"), ORCA_PORT: "0", ORCA_HC_BIN: hcBin, HC_SESSION: "orca-repo-identity-433",
    XDG_RUNTIME_DIR: join(runDir, "xdg-runtime"), XDG_DATA_HOME: join(runDir, "xdg-data"),
  };
  const server = await startServer({ configOptions: { env, homeDir: runDir }, sessionLocator: EMPTY_SESSIONS });
  try {
    const wanted = terminals.map((spec) => spec.name).sort();
    let groups: readonly BoardGroup[] = [];
    await vi.waitFor(async () => {
      groups = await listGroups(server);
      expect(groups.flatMap((group) => group.members).sort()).toEqual(wanted);
    }, { timeout: 3_000, interval: 25 });
    return groups;
  } finally {
    await server.stop();
  }
}

/** Terminal names as the board groups them: each group's names sorted, groups ordered by their first name. */
export function partition(groups: readonly BoardGroup[]): readonly (readonly string[])[] {
  return groups.map((group) => group.members).sort((a, b) => (a[0] ?? "").localeCompare(b[0] ?? ""));
}

/** The group holding terminal `name`. */
export function groupOf(groups: readonly BoardGroup[], name: string): BoardGroup {
  const found = groups.find((group) => group.members.includes(name));
  if (found === undefined) throw new Error(`no group lists terminal ${name}`);
  return found;
}
