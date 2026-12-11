import { spawn, type ChildProcessByStdio } from "node:child_process";
import type { Readable } from "node:stream";
import { parseJson, type GithubUnavailableReason } from "@orca-board/contract";
import { z } from "zod";

const GITHUB_HOST = "github.com";
const MAX_STDOUT_BYTES = 16 * 1024 * 1024;
const MAX_STDERR_BYTES = 256 * 1024;
const SIGKILL_GRACE_MS = 300;
const POST_KILL_SETTLE_MS = 500;
const CACHE_PRUNE_THRESHOLD = 128;
const REPO_SEGMENT_PATTERN = /^[A-Za-z0-9._-]+$/u;

const NOT_LOGGED_IN_PATTERNS: readonly RegExp[] = [
  /\bgh auth login\b/iu,
  /\bHTTP 401\b/iu,
  /\bBad credentials\b/iu,
  /\bRequires authentication\b/iu,
  /\bauthentication required\b/iu,
  /\bnot logged into any GitHub hosts\b/iu,
];

const NO_ACCESS_PATTERNS: readonly RegExp[] = [
  /\bHTTP 403\b/iu,
  /\bHTTP 404\b/iu,
  /Could not resolve to a Repository\b/iu,
  /\bRepository not found\b/iu,
  /\bResource not accessible\b/iu,
  /\bneeds the "[^"]+" scope\b/iu,
];

export interface GithubCliAdapterOptions {
  readonly ghCommand?: string;
  readonly timeoutMs: number;
  readonly cacheTtlMs: number;
  readonly now?: () => number;
}

export type GithubReadResult =
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly reason: GithubUnavailableReason };

export interface GithubCliAdapter {
  readJson(remote: string, args: readonly string[]): Promise<GithubReadResult>;
  readApi(remote: string, path: string): Promise<GithubReadResult>;
}

export interface GithubRepoTarget {
  readonly owner: string;
  readonly repo: string;
  readonly slug: string;
}

interface CacheEntry {
  readonly data: unknown;
  readonly expiresAtMs: number;
}

interface GhRunState {
  readonly stdoutChunks: Buffer[];
  readonly stderrChunks: Buffer[];
  stdoutBytes: number;
  stderrBytes: number;
  stdoutOverflow: boolean;
  timedOut: boolean;
}

function isValidRepoSegment(segment: string): boolean {
  return (
    segment.length > 0 &&
    segment !== "." &&
    segment !== ".." &&
    !segment.startsWith("-") &&
    REPO_SEGMENT_PATTERN.test(segment)
  );
}

export function parseGithubRemote(remote: string): GithubRepoTarget | null {
  const trimmed = remote.trim();
  const parts = trimmed.split("/");
  if (parts.length !== 3) return null;
  const [host, rawOwner, rawRepo] = parts;
  if (host === undefined || rawOwner === undefined || rawRepo === undefined) return null;
  if (host.toLowerCase() !== GITHUB_HOST) return null;
  if (!isValidRepoSegment(rawOwner) || !isValidRepoSegment(rawRepo)) return null;
  const owner = rawOwner.toLowerCase();
  const repo = rawRepo.toLowerCase();
  return { owner, repo, slug: `${owner}/${repo}` };
}

export function buildReadJsonArgv(
  args: readonly string[],
  slug: string,
): readonly string[] {
  const sepIndex = args.indexOf("--");
  if (sepIndex === -1) return [...args, "--repo", slug];
  return [...args.slice(0, sepIndex), "--repo", slug, ...args.slice(sepIndex)];
}

export function buildReadApiArgv(
  path: string,
  target: GithubRepoTarget,
): readonly string[] | null {
  const resolved = path
    .replaceAll("{owner}", target.owner)
    .replaceAll("{repo}", target.repo);
  if (resolved.length === 0 || resolved.startsWith("-") || /[\s\0]/u.test(resolved)) {
    return null;
  }
  return ["api", "--method", "GET", resolved];
}

export function classifyGhFailure(
  exitCode: number | null,
  stderrText: string,
): GithubUnavailableReason {
  if (exitCode === 4) return "not_logged_in";
  if (NOT_LOGGED_IN_PATTERNS.some((pattern) => pattern.test(stderrText))) {
    return "not_logged_in";
  }
  if (NO_ACCESS_PATTERNS.some((pattern) => pattern.test(stderrText))) {
    return "no_access";
  }
  return "failed";
}

export function parseGhJsonOutput(stdoutText: string): GithubReadResult {
  try {
    return { ok: true, data: parseJson(stdoutText, z.unknown()) };
  } catch (err: unknown) {
    if (err instanceof SyntaxError || err instanceof z.ZodError) {
      return { ok: false, reason: "failed" };
    }
    throw err;
  }
}

function buildGhEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (key !== "GH_REPO" && value !== undefined) env[key] = value;
  }
  return {
    ...env,
    GH_PROMPT_DISABLED: "1",
    GH_NO_UPDATE_NOTIFIER: "1",
    GH_NO_EXTENSION_UPDATE_NOTIFIER: "1",
    GH_SPINNER_DISABLED: "1",
    NO_COLOR: "1",
    CLICOLOR: "0",
    LC_ALL: "C",
  };
}

function signalPid(targetPid: number, signal: NodeJS.Signals): boolean {
  try {
    process.kill(targetPid, signal);
    return true;
  } catch (err: unknown) {
    const code = err instanceof Error && "code" in err ? err.code : undefined;
    if (code === "ESRCH" || code === "EPERM") return false;
    throw err;
  }
}

function terminateChildGroup(pid: number | undefined, signal: NodeJS.Signals): void {
  if (pid === undefined || pid <= 0) return;
  if (!signalPid(-pid, signal)) signalPid(pid, signal);
}

function attachCollectors(
  child: ChildProcessByStdio<null, Readable, Readable>,
  state: GhRunState,
): void {
  child.stdout.on("data", (chunk: Buffer) => {
    if (state.stdoutOverflow) return;
    if (state.stdoutBytes + chunk.length > MAX_STDOUT_BYTES) {
      state.stdoutOverflow = true;
      terminateChildGroup(child.pid, "SIGTERM");
      return;
    }
    state.stdoutChunks.push(chunk);
    state.stdoutBytes += chunk.length;
  });
  child.stderr.on("data", (chunk: Buffer) => {
    const remaining = MAX_STDERR_BYTES - state.stderrBytes;
    if (remaining <= 0) return;
    const slice = chunk.length > remaining ? chunk.subarray(0, remaining) : chunk;
    state.stderrChunks.push(slice);
    state.stderrBytes += slice.length;
  });
}

function resolveGhClose(state: GhRunState, code: number | null): GithubReadResult {
  if (state.timedOut) return { ok: false, reason: "timeout" };
  if (state.stdoutOverflow) return { ok: false, reason: "failed" };
  if (code !== 0) {
    const stderrText = Buffer.concat(state.stderrChunks).toString("utf8");
    return { ok: false, reason: classifyGhFailure(code, stderrText) };
  }
  return parseGhJsonOutput(Buffer.concat(state.stdoutChunks).toString("utf8"));
}

function runGhProcess(params: {
  readonly ghCommand: string;
  readonly argv: readonly string[];
  readonly timeoutMs: number;
}): Promise<GithubReadResult> {
  return new Promise((resolveResult) => {
    const child = spawn(params.ghCommand, [...params.argv], {
      shell: false,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: buildGhEnv(),
    });
    const state: GhRunState = {
      stdoutChunks: [], stderrChunks: [], stdoutBytes: 0, stderrBytes: 0,
      stdoutOverflow: false, timedOut: false,
    };
    const timers: NodeJS.Timeout[] = [];
    let settled = false;
    const finish = (result: GithubReadResult): void => {
      if (settled) return;
      settled = true;
      for (const t of timers) clearTimeout(t);
      resolveResult(result);
    };
    const scheduleTimer = (fn: () => void, ms: number): void => {
      const t = setTimeout(fn, ms);
      t.unref();
      timers.push(t);
    };
    scheduleTimer(() => {
      state.timedOut = true;
      terminateChildGroup(child.pid, "SIGTERM");
      scheduleTimer(() => {
        terminateChildGroup(child.pid, "SIGKILL");
        scheduleTimer(() => { finish({ ok: false, reason: "timeout" }); }, POST_KILL_SETTLE_MS);
      }, SIGKILL_GRACE_MS);
    }, Math.max(1, params.timeoutMs));

    attachCollectors(child, state);
    child.on("error", (err: NodeJS.ErrnoException) => {
      finish({ ok: false, reason: err.code === "ENOENT" ? "gh_not_found" : "failed" });
    });
    child.on("close", (code) => { finish(resolveGhClose(state, code)); });
  });
}

class GithubCliAdapterImpl implements GithubCliAdapter {
  private readonly ghCommand: string;
  private readonly timeoutMs: number;
  private readonly cacheTtlMs: number;
  private readonly now: () => number;
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inflight = new Map<string, Promise<GithubReadResult>>();

  constructor(options: GithubCliAdapterOptions) {
    this.ghCommand = options.ghCommand ?? "gh";
    this.timeoutMs = options.timeoutMs;
    this.cacheTtlMs = options.cacheTtlMs;
    this.now = options.now ?? (() => Date.now());
  }

  private pruneExpired(nowMs: number): void {
    if (this.cache.size < CACHE_PRUNE_THRESHOLD) return;
    for (const [key, entry] of this.cache.entries()) {
      if (entry.expiresAtMs <= nowMs) this.cache.delete(key);
    }
  }

  private readCached(cacheKey: string, argv: readonly string[]): Promise<GithubReadResult> {
    const nowMs = this.now();
    if (this.cacheTtlMs > 0) {
      const cached = this.cache.get(cacheKey);
      if (cached !== undefined) {
        if (nowMs < cached.expiresAtMs) return Promise.resolve({ ok: true, data: cached.data });
        this.cache.delete(cacheKey);
      }
    }
    const pending = this.inflight.get(cacheKey);
    if (pending !== undefined) return pending;

    const promise = runGhProcess({ ghCommand: this.ghCommand, argv, timeoutMs: this.timeoutMs })
      .then((result) => {
        if (result.ok && this.cacheTtlMs > 0) {
          const completedAt = this.now();
          this.pruneExpired(completedAt);
          this.cache.set(cacheKey, { data: result.data, expiresAtMs: completedAt + this.cacheTtlMs });
        }
        return result;
      })
      .finally(() => {
        this.inflight.delete(cacheKey);
      });
    this.inflight.set(cacheKey, promise);
    return promise;
  }

  readJson(remote: string, args: readonly string[]): Promise<GithubReadResult> {
    const target = parseGithubRemote(remote);
    if (target === null) return Promise.resolve({ ok: false, reason: "not_on_github" });
    const argv = buildReadJsonArgv(args, target.slug);
    const cacheKey = JSON.stringify(["json", target.slug, [...args]]);
    return this.readCached(cacheKey, argv);
  }

  readApi(remote: string, path: string): Promise<GithubReadResult> {
    const target = parseGithubRemote(remote);
    if (target === null) return Promise.resolve({ ok: false, reason: "not_on_github" });
    const argv = buildReadApiArgv(path, target);
    if (argv === null) return Promise.resolve({ ok: false, reason: "failed" });
    const cacheKey = JSON.stringify(["api", target.slug, argv[3]]);
    return this.readCached(cacheKey, argv);
  }
}

export function createGithubCliAdapter(options: GithubCliAdapterOptions): GithubCliAdapter {
  return new GithubCliAdapterImpl(options);
}
