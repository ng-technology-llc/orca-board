import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import { basename, dirname, posix, resolve } from "node:path";
import { promisify } from "node:util";
import {
  LOCAL_MACHINE_CODE,
  deriveLocalProjectId,
  deriveRemoteProjectId,
  type MachineCode,
  type ProjectSummary,
} from "@orca-board/contract";
import type { HerdrClientPort } from "./herdr-types.ts";
import type { ServerLogger } from "./logger.ts";

const execFileAsync = promisify(execFile);

interface ResolveProjectInput {
  readonly machineCode: MachineCode;
  readonly hcMachineName: string | null;
  readonly cwd: string;
  readonly machineConnected: boolean;
}

export interface ProjectResolverPort {
  resolveProject(input: ResolveProjectInput): Promise<ProjectSummary>;
  clearCache(): void;
}

type GitCommandOutcome =
  | { readonly ok: true; readonly stdout: string }
  | { readonly ok: false; readonly kind: "git_exit"; readonly reason: string }
  | { readonly ok: false; readonly kind: "transient"; readonly reason: string };

export interface ProjectResolverOptions {
  readonly herdrClient: HerdrClientPort;
  readonly cacheTtlMs: number;
  readonly remoteExecTimeoutSeconds: number;
  readonly logger: ServerLogger;
  readonly now?: () => number;
  readonly runLocalGit?: (cwd: string, args: readonly string[]) => Promise<GitCommandOutcome>;
  readonly resolveLocalRealpath?: (cwd: string) => Promise<string>;
}

interface CacheEntry {
  readonly project: ProjectSummary;
  readonly expiresAtMs: number;
}

interface UncachedOutcome {
  readonly project: ProjectSummary;
  readonly cacheable: boolean;
}

function normalizeDisplayName(dirPath: string): string {
  const trimmed = dirPath.replace(/[\\/]+$/u, "");
  if (trimmed.length === 0) return "root";
  const base = posix.basename(trimmed.replaceAll("\\", "/"));
  return base.length > 0 ? base.slice(0, 200) : basename(trimmed).slice(0, 200);
}

function deriveRepoRootFromCommonDir(commonDir: string): string {
  const cleaned = commonDir.trim().replace(/[\\/]+$/u, "");
  if (cleaned.endsWith("/.git") || cleaned.endsWith("\\.git")) {
    return dirname(cleaned);
  }
  return cleaned;
}

export function buildProjectSummaryFromGit(params: {
  readonly machineCode: MachineCode;
  readonly canonicalCwd: string;
  readonly gitCommonDir: string | null;
  readonly originUrl: string | null;
}): ProjectSummary {
  if (params.gitCommonDir !== null) {
    const repoRoot = deriveRepoRootFromCommonDir(params.gitCommonDir);
    const repoName = normalizeDisplayName(repoRoot);
    if (params.originUrl !== null) {
      const remoteId = deriveRemoteProjectId(params.originUrl);
      if (remoteId !== null) {
        return { kind: "remote_repo", id: remoteId, machineCode: null, name: repoName };
      }
    }
    return {
      kind: "local",
      id: deriveLocalProjectId(params.machineCode, repoRoot),
      machineCode: params.machineCode,
      name: repoName,
    };
  }
  return {
    kind: "local",
    id: deriveLocalProjectId(params.machineCode, params.canonicalCwd),
    machineCode: params.machineCode,
    name: normalizeDisplayName(params.canonicalCwd),
  };
}

async function defaultRunLocalGit(
  cwd: string,
  args: readonly string[],
): Promise<GitCommandOutcome> {
  try {
    const { stdout } = await execFileAsync("git", ["-C", cwd, ...args], {
      timeout: 3000,
      maxBuffer: 256 * 1024,
    });
    return { ok: true, stdout: stdout.trim() };
  } catch (err: unknown) {
    const reason = err instanceof Error ? err.message : String(err);
    const isGitExit =
      err instanceof Error &&
      "code" in err &&
      typeof err.code === "number" &&
      err.code > 0;
    return { ok: false, kind: isGitExit ? "git_exit" : "transient", reason };
  }
}

async function defaultResolveLocalRealpath(cwd: string): Promise<string> {
  try {
    return await realpath(cwd);
  } catch (err: unknown) {
    if (err instanceof Error && "code" in err && err.code === "ENOENT") {
      return resolve(cwd);
    }
    throw err;
  }
}

function decodeBase64Utf8(encoded: string): string {
  return Buffer.from(encoded, "base64").toString("utf8").trim();
}

const COMMON_DIR_ARGS: readonly string[] = [
  "rev-parse",
  "--path-format=absolute",
  "--git-common-dir",
];
const ORIGIN_ARGS: readonly string[] = ["remote", "get-url", "origin"];

class ProjectResolverImpl implements ProjectResolverPort {
  private readonly options: ProjectResolverOptions;
  private readonly now: () => number;
  private readonly runLocalGit: (cwd: string, args: readonly string[]) => Promise<GitCommandOutcome>;
  private readonly resolveLocalRealpath: (cwd: string) => Promise<string>;
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inflight = new Map<string, Promise<ProjectSummary>>();

  constructor(options: ProjectResolverOptions) {
    this.options = options;
    this.now = options.now ?? (() => Date.now());
    this.runLocalGit = options.runLocalGit ?? defaultRunLocalGit;
    this.resolveLocalRealpath = options.resolveLocalRealpath ?? defaultResolveLocalRealpath;
  }

  private async runRemoteGit(
    machineCode: MachineCode,
    hcMachineName: string,
    cwd: string,
    args: readonly string[],
  ): Promise<GitCommandOutcome> {
    try {
      const result = await this.options.herdrClient.execOnMachine({
        machineName: hcMachineName,
        machineCode,
        cwd,
        argv: ["git", ...args],
        timeoutSeconds: this.options.remoteExecTimeoutSeconds,
      });
      if (result.timed_out) {
        return { ok: false, kind: "transient", reason: "remote_git_timeout" };
      }
      if (result.code === null || result.code === undefined) {
        return { ok: false, kind: "transient", reason: "remote_git_signaled" };
      }
      if (result.code !== 0) {
        return { ok: false, kind: "git_exit", reason: `remote_git_exit_${String(result.code)}` };
      }
      return { ok: true, stdout: decodeBase64Utf8(result.stdout) };
    } catch (err: unknown) {
      const reason = err instanceof Error ? err.message : String(err);
      this.options.logger.debug("remote_git_exec_failed", { machineCode, error: err });
      return { ok: false, kind: "transient", reason };
    }
  }

  private async resolveLocal(input: ResolveProjectInput): Promise<UncachedOutcome> {
    const canonicalCwd = await this.resolveLocalRealpath(input.cwd);
    const commonDirRes = await this.runLocalGit(canonicalCwd, COMMON_DIR_ARGS);
    if (!commonDirRes.ok || commonDirRes.stdout.length === 0) {
      return {
        project: buildProjectSummaryFromGit({
          machineCode: input.machineCode,
          canonicalCwd,
          gitCommonDir: null,
          originUrl: null,
        }),
        cacheable: !commonDirRes.ok ? commonDirRes.kind === "git_exit" : true,
      };
    }
    const originRes = await this.runLocalGit(canonicalCwd, ORIGIN_ARGS);
    return {
      project: buildProjectSummaryFromGit({
        machineCode: input.machineCode,
        canonicalCwd,
        gitCommonDir: commonDirRes.stdout,
        originUrl: originRes.ok && originRes.stdout.length > 0 ? originRes.stdout : null,
      }),
      cacheable: originRes.ok || originRes.kind === "git_exit",
    };
  }

  private async resolveRemote(
    input: ResolveProjectInput,
    hcMachineName: string,
  ): Promise<UncachedOutcome> {
    if (!input.machineConnected) {
      return {
        project: buildProjectSummaryFromGit({
          machineCode: input.machineCode,
          canonicalCwd: input.cwd,
          gitCommonDir: null,
          originUrl: null,
        }),
        cacheable: false,
      };
    }
    const commonDirRes = await this.runRemoteGit(
      input.machineCode,
      hcMachineName,
      input.cwd,
      COMMON_DIR_ARGS,
    );
    if (!commonDirRes.ok || commonDirRes.stdout.length === 0) {
      return {
        project: buildProjectSummaryFromGit({
          machineCode: input.machineCode,
          canonicalCwd: input.cwd,
          gitCommonDir: null,
          originUrl: null,
        }),
        cacheable: !commonDirRes.ok ? commonDirRes.kind === "git_exit" : true,
      };
    }
    const originRes = await this.runRemoteGit(
      input.machineCode,
      hcMachineName,
      input.cwd,
      ORIGIN_ARGS,
    );
    return {
      project: buildProjectSummaryFromGit({
        machineCode: input.machineCode,
        canonicalCwd: input.cwd,
        gitCommonDir: commonDirRes.stdout,
        originUrl: originRes.ok && originRes.stdout.length > 0 ? originRes.stdout : null,
      }),
      cacheable: originRes.ok || originRes.kind === "git_exit",
    };
  }

  async resolveProject(input: ResolveProjectInput): Promise<ProjectSummary> {
    const key = `${input.machineCode}::${input.cwd}`;
    const cached = this.cache.get(key);
    if (cached !== undefined && cached.expiresAtMs > this.now()) {
      return cached.project;
    }
    const pending = this.inflight.get(key);
    if (pending !== undefined) return pending;

    const run =
      input.machineCode === LOCAL_MACHINE_CODE || input.hcMachineName === null
        ? this.resolveLocal(input)
        : this.resolveRemote(input, input.hcMachineName);
    const promise = run
      .then((outcome) => {
        if (outcome.cacheable) {
          this.cache.set(key, {
            project: outcome.project,
            expiresAtMs: this.now() + this.options.cacheTtlMs,
          });
        }
        return outcome.project;
      })
      .finally(() => {
        this.inflight.delete(key);
      });
    this.inflight.set(key, promise);
    return promise;
  }

  clearCache(): void {
    this.cache.clear();
  }
}

export function createProjectResolver(
  options: ProjectResolverOptions,
): ProjectResolverPort {
  return new ProjectResolverImpl(options);
}
