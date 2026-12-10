import { execFile } from "node:child_process";
import { realpath } from "node:fs/promises";
import { resolve } from "node:path";
import { promisify } from "node:util";
import {
  LOCAL_MACHINE_CODE,
  deriveRemoteProjectId,
  normalizeGitRemoteUrl,
  type MachineCode,
  type ProjectSummary,
} from "@orca-board/contract";
import type { HerdrClientPort } from "./herdr-types.ts";
import type { ServerLogger } from "./logger.ts";
import {
  COMMON_DIR_ARGS,
  buildLocalProjectSummary,
  deriveRepoRootFromCommonDir,
  extractRemoteProjectName,
  resolveGitRepositoryProject,
  type GitCommandOutcome,
  type GitRunner,
  type UncachedProjectOutcome,
} from "./project-resolver-git.ts";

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

export function buildProjectSummaryFromGit(params: {
  readonly machineCode: MachineCode;
  readonly canonicalCwd: string;
  readonly gitCommonDir: string | null;
  readonly originUrl: string | null;
}): ProjectSummary {
  if (params.gitCommonDir !== null) {
    const repoRoot = deriveRepoRootFromCommonDir(params.gitCommonDir);
    if (params.originUrl !== null) {
      const normalizedRemote = normalizeGitRemoteUrl(params.originUrl);
      const remoteId = deriveRemoteProjectId(params.originUrl);
      if (remoteId !== null && normalizedRemote !== null) {
        return {
          kind: "remote_repo",
          id: remoteId,
          machineCode: null,
          name: extractRemoteProjectName(normalizedRemote),
        };
      }
    }
    return buildLocalProjectSummary(params.machineCode, repoRoot);
  }
  return buildLocalProjectSummary(params.machineCode, params.canonicalCwd);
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
      return { ok: true, stdout: result.stdout.toString("utf8").trim() };
    } catch (err: unknown) {
      const reason = err instanceof Error ? err.message : String(err);
      this.options.logger.debug("remote_git_exec_failed", { machineCode, error: err });
      return { ok: false, kind: "transient", reason };
    }
  }

  private async resolveWithGitRunner(
    machineCode: MachineCode,
    canonicalCwd: string,
    runGit: GitRunner,
  ): Promise<UncachedProjectOutcome> {
    const commonDirRes = await runGit(canonicalCwd, COMMON_DIR_ARGS);
    if (!commonDirRes.ok || commonDirRes.stdout.length === 0) {
      return {
        project: buildLocalProjectSummary(machineCode, canonicalCwd),
        cacheable: !commonDirRes.ok ? commonDirRes.kind === "git_exit" : true,
      };
    }
    return resolveGitRepositoryProject({
      machineCode,
      initialCommonDir: commonDirRes.stdout,
      initialProbeCwd: canonicalCwd,
      runGit,
    });
  }

  private async resolveLocal(input: ResolveProjectInput): Promise<UncachedProjectOutcome> {
    const canonicalCwd = await this.resolveLocalRealpath(input.cwd);
    return this.resolveWithGitRunner(input.machineCode, canonicalCwd, this.runLocalGit);
  }

  private async resolveRemote(
    input: ResolveProjectInput,
    hcMachineName: string,
  ): Promise<UncachedProjectOutcome> {
    if (!input.machineConnected) {
      return {
        project: buildLocalProjectSummary(input.machineCode, input.cwd),
        cacheable: false,
      };
    }
    return this.resolveWithGitRunner(input.machineCode, input.cwd, (cwd, args) =>
      this.runRemoteGit(input.machineCode, hcMachineName, cwd, args),
    );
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
