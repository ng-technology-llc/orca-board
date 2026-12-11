import {
  AGENT_FILES_DEFAULT_LIMIT,
  LOCAL_MACHINE_CODE,
  type AgentFilesUnavailableReason,
  type AgentId,
  type ListAgentFilesInput,
  type ListAgentFilesOutput,
  type MachineCode,
} from "@orca-board/contract";
import {
  listGitRepoFiles,
  resolveGitRepoRoot,
  type GitRepoCommandTarget,
  type ListGitRepoFilesResult,
  type ResolveGitRepoRootResult,
} from "../adapters/git-repo-files-adapter.ts";
import type { HerdrClientPort, HerdrTerminal } from "../adapters/herdr-types.ts";
import type { ServerLogger } from "../adapters/logger.ts";
import { indexRepoFiles, matchIndexedRepoFiles, type IndexedRepoFile } from "./agent-files-matcher.ts";
import type { BoardService } from "./board-service.ts";

export const AGENT_FILES_CACHE_TTL_MS = 30_000;
const MAX_ROOT_CACHE_ENTRIES = 256;
const MAX_FILES_CACHE_ENTRIES = 64;

export type AgentFilesError =
  | { readonly ok: false; readonly code: "AGENT_NOT_FOUND"; readonly agentId: AgentId }
  | { readonly ok: false; readonly code: "MACHINE_UNREACHABLE"; readonly machineCode: MachineCode }
  | {
      readonly ok: false;
      readonly code: "AGENT_FILES_UNAVAILABLE";
      readonly reason: AgentFilesUnavailableReason;
    };

type ListAgentFilesResult =
  | { readonly ok: true; readonly output: ListAgentFilesOutput }
  | AgentFilesError;

export interface AgentFilesServiceOptions {
  readonly boardService: BoardService;
  readonly herdrClient: HerdrClientPort;
  readonly logger: ServerLogger;
  readonly gitTimeoutSeconds: number;
  readonly cacheTtlMs?: number;
  readonly now?: () => Date;
  readonly resolveRepoRoot?: (target: GitRepoCommandTarget) => Promise<ResolveGitRepoRootResult>;
  readonly listRepoFiles?: (target: GitRepoCommandTarget) => Promise<ListGitRepoFilesResult>;
}

export interface AgentFilesService {
  listFiles(input: ListAgentFilesInput): Promise<ListAgentFilesResult>;
}

interface RootCacheEntry {
  readonly root: string;
  readonly fetchedAtMs: number;
  readonly seq: number;
}

interface FilesSnapshot {
  readonly root: string;
  readonly files: readonly IndexedRepoFile[];
  readonly indexTruncated: boolean;
  readonly fetchedAt: string;
}

interface FilesCacheEntry {
  readonly snapshot: FilesSnapshot;
  readonly fetchedAtMs: number;
  readonly seq: number;
}

type RepoFilesLoadResult =
  | { readonly ok: true; readonly snapshot: FilesSnapshot }
  | AgentFilesError;

interface ResolvedAgentTarget {
  readonly machineName: string | null;
  readonly machineCode: MachineCode;
  readonly cwd: string;
  readonly cwdCacheKey: string;
}

function normalizeDirectoryKey(cwd: string): string {
  const trimmed = cwd.trim();
  return trimmed.length > 1 ? trimmed.replace(/[\\/]+$/u, "") : trimmed;
}

function pickAgentWorkingDirectory(terminal: HerdrTerminal | null): string | null {
  if (terminal === null) return null;
  const foregroundCwd = terminal.foreground?.cwd.trim();
  if (foregroundCwd !== undefined && foregroundCwd.length > 0) return foregroundCwd;
  const terminalCwd = terminal.cwd.trim();
  return terminalCwd.length > 0 ? terminalCwd : null;
}

function setBoundedMapEntry<K, V>(map: Map<K, V>, key: K, value: V, maxEntries: number): void {
  if (map.has(key)) map.delete(key);
  map.set(key, value);
  while (map.size > maxEntries) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

class AgentFilesServiceImpl implements AgentFilesService {
  private readonly options: AgentFilesServiceOptions;
  private readonly cacheTtlMs: number;
  private readonly now: () => Date;
  private readonly resolveRepoRootFn: (target: GitRepoCommandTarget) => Promise<ResolveGitRepoRootResult>;
  private readonly listRepoFilesFn: (target: GitRepoCommandTarget) => Promise<ListGitRepoFilesResult>;
  private readonly rootCache = new Map<string, RootCacheEntry>();
  private readonly filesCache = new Map<string, FilesCacheEntry>();
  private readonly inflightRootNormal = new Map<string, Promise<ResolveGitRepoRootResult>>();
  private readonly inflightRootRefresh = new Map<string, Promise<ResolveGitRepoRootResult>>();
  private readonly inflightFilesNormal = new Map<string, Promise<RepoFilesLoadResult>>();
  private readonly inflightFilesRefresh = new Map<string, Promise<RepoFilesLoadResult>>();
  private nextSeq = 0;

  constructor(options: AgentFilesServiceOptions) {
    this.options = options;
    this.cacheTtlMs = options.cacheTtlMs ?? AGENT_FILES_CACHE_TTL_MS;
    this.now = options.now ?? (() => new Date());
    this.resolveRepoRootFn = options.resolveRepoRoot ?? resolveGitRepoRoot;
    this.listRepoFilesFn = options.listRepoFiles ?? listGitRepoFiles;
  }

  private resolveTarget(
    agentId: AgentId,
  ): { readonly ok: true; readonly target: ResolvedAgentTarget } | AgentFilesError {
    const runtime = this.options.boardService.getAgentRuntime(agentId);
    if (runtime === null) {
      return { ok: false, code: "AGENT_NOT_FOUND", agentId };
    }
    const { machineCode, hcMachineName, machineConnected } = runtime.machineInfo;
    if (
      !machineConnected ||
      runtime.summary.machineReachable === false ||
      (machineCode !== LOCAL_MACHINE_CODE && hcMachineName === null)
    ) {
      return { ok: false, code: "MACHINE_UNREACHABLE", machineCode };
    }
    const cwd = pickAgentWorkingDirectory(runtime.terminal);
    if (cwd === null) {
      return {
        ok: false,
        code: "AGENT_FILES_UNAVAILABLE",
        reason: "terminal_cwd_unavailable",
      };
    }
    return {
      ok: true,
      target: {
        machineName: hcMachineName,
        machineCode,
        cwd,
        cwdCacheKey: `${machineCode}\0${normalizeDirectoryKey(cwd)}`,
      },
    };
  }

  private async getOrResolveRoot(
    target: ResolvedAgentTarget,
    refresh: boolean,
  ): Promise<ResolveGitRepoRootResult> {
    const nowMs = this.now().getTime();
    if (!refresh) {
      const cached = this.rootCache.get(target.cwdCacheKey);
      if (cached !== undefined && nowMs - cached.fetchedAtMs < this.cacheTtlMs) {
        return { ok: true, root: cached.root };
      }
      const pending =
        this.inflightRootRefresh.get(target.cwdCacheKey) ??
        this.inflightRootNormal.get(target.cwdCacheKey);
      if (pending !== undefined) return pending;
    } else {
      const pendingRefresh = this.inflightRootRefresh.get(target.cwdCacheKey);
      if (pendingRefresh !== undefined) return pendingRefresh;
    }

    this.nextSeq += 1;
    const seq = this.nextSeq;
    const inflightMap = refresh ? this.inflightRootRefresh : this.inflightRootNormal;
    const task = this.resolveRepoRootFn({
      herdrClient: this.options.herdrClient,
      machineName: target.machineName,
      machineCode: target.machineCode,
      cwd: target.cwd,
      timeoutSeconds: this.options.gitTimeoutSeconds,
      logger: this.options.logger,
    }).then((res) => {
      if (res.ok) {
        const existing = this.rootCache.get(target.cwdCacheKey);
        if (existing === undefined || seq >= existing.seq) {
          setBoundedMapEntry(
            this.rootCache,
            target.cwdCacheKey,
            { root: res.root, fetchedAtMs: this.now().getTime(), seq },
            MAX_ROOT_CACHE_ENTRIES,
          );
        }
      }
      return res;
    });
    inflightMap.set(target.cwdCacheKey, task);
    try {
      return await task;
    } finally {
      if (inflightMap.get(target.cwdCacheKey) === task) {
        inflightMap.delete(target.cwdCacheKey);
      }
    }
  }

  private async getOrLoadRepoFiles(
    target: ResolvedAgentTarget,
    root: string,
    refresh: boolean,
  ): Promise<RepoFilesLoadResult> {
    const repoKey = `${target.machineCode}\0${root}`;
    const nowMs = this.now().getTime();
    if (!refresh) {
      const cached = this.filesCache.get(repoKey);
      if (cached !== undefined && nowMs - cached.fetchedAtMs < this.cacheTtlMs) {
        return { ok: true, snapshot: cached.snapshot };
      }
      const pending =
        this.inflightFilesRefresh.get(repoKey) ?? this.inflightFilesNormal.get(repoKey);
      if (pending !== undefined) return pending;
    } else {
      const pendingRefresh = this.inflightFilesRefresh.get(repoKey);
      if (pendingRefresh !== undefined) return pendingRefresh;
    }

    this.nextSeq += 1;
    const seq = this.nextSeq;
    const inflightMap = refresh ? this.inflightFilesRefresh : this.inflightFilesNormal;
    const task: Promise<RepoFilesLoadResult> = this.listRepoFilesFn({
      herdrClient: this.options.herdrClient,
      machineName: target.machineName,
      machineCode: target.machineCode,
      cwd: root,
      timeoutSeconds: this.options.gitTimeoutSeconds,
      logger: this.options.logger,
    }).then((res): RepoFilesLoadResult => {
      if (!res.ok) return res;
      const fetchedAtMs = this.now().getTime();
      const snapshot: FilesSnapshot = {
        root,
        files: indexRepoFiles(res.paths),
        indexTruncated: res.indexTruncated,
        fetchedAt: new Date(fetchedAtMs).toISOString(),
      };
      const existing = this.filesCache.get(repoKey);
      if (existing === undefined || seq >= existing.seq) {
        setBoundedMapEntry(
          this.filesCache,
          repoKey,
          { snapshot, fetchedAtMs, seq },
          MAX_FILES_CACHE_ENTRIES,
        );
      }
      return { ok: true, snapshot };
    });
    inflightMap.set(repoKey, task);
    try {
      return await task;
    } finally {
      if (inflightMap.get(repoKey) === task) {
        inflightMap.delete(repoKey);
      }
    }
  }

  async listFiles(input: ListAgentFilesInput): Promise<ListAgentFilesResult> {
    const resolved = this.resolveTarget(input.agentId);
    if (!resolved.ok) return resolved;

    const refresh = input.refresh === true;
    const rootRes = await this.getOrResolveRoot(resolved.target, refresh);
    if (!rootRes.ok) return rootRes;

    const filesRes = await this.getOrLoadRepoFiles(resolved.target, rootRes.root, refresh);
    if (!filesRes.ok) return filesRes;

    const limit = input.limit ?? AGENT_FILES_DEFAULT_LIMIT;
    const matched = matchIndexedRepoFiles(filesRes.snapshot.files, input.query, limit);
    return {
      ok: true,
      output: {
        root: filesRes.snapshot.root,
        files: [...matched.files],
        truncated: matched.truncated,
        indexTruncated: filesRes.snapshot.indexTruncated,
        fetchedAt: filesRes.snapshot.fetchedAt,
      },
    };
  }
}

export function createAgentFilesService(
  options: AgentFilesServiceOptions,
): AgentFilesService {
  return new AgentFilesServiceImpl(options);
}
