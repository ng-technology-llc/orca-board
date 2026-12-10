import {
  LOCAL_MACHINE_CODE,
  type AgentId,
  type ListAgentSlashCommandsInput,
  type ListAgentSlashCommandsOutput,
  type MachineCode,
} from "@orca-board/contract";
import {
  probeClaudeSlashCommands,
  type ProbeClaudeSlashCommandsOptions,
  type ProbeClaudeSlashCommandsResult,
} from "../adapters/claude-slash-commands-probe.ts";
import type { HerdrClientPort, HerdrTerminal } from "../adapters/herdr-types.ts";
import type { ServerLogger } from "../adapters/logger.ts";
import type { BoardService } from "./board-service.ts";

const SLASH_COMMANDS_CACHE_TTL_MS = 10 * 60 * 1000;

export type AgentSlashCommandsError =
  | { readonly ok: false; readonly code: "AGENT_NOT_FOUND"; readonly agentId: AgentId }
  | { readonly ok: false; readonly code: "MACHINE_UNREACHABLE"; readonly machineCode: MachineCode }
  | { readonly ok: false; readonly code: "SLASH_COMMANDS_UNAVAILABLE"; readonly reason: string };

type ListAgentSlashCommandsResult =
  | { readonly ok: true; readonly output: ListAgentSlashCommandsOutput }
  | AgentSlashCommandsError;

export interface AgentSlashCommandsServiceOptions {
  readonly boardService: BoardService;
  readonly herdrClient: HerdrClientPort;
  readonly logger: ServerLogger;
  readonly probeTimeoutSeconds: number;
  readonly homeDir?: string;
  readonly cacheTtlMs?: number;
  readonly now?: () => Date;
  readonly probeClaude?: (
    options: ProbeClaudeSlashCommandsOptions,
  ) => Promise<ProbeClaudeSlashCommandsResult>;
}

export interface AgentSlashCommandsService {
  listSlashCommands(input: ListAgentSlashCommandsInput): Promise<ListAgentSlashCommandsResult>;
}

interface CacheEntry {
  readonly fetchedAtMs: number;
  readonly seq: number;
  readonly output: ListAgentSlashCommandsOutput;
}

function normalizeCwdKey(cwd: string): string {
  const trimmed = cwd.trim();
  return trimmed.length > 1 ? trimmed.replace(/[\\/]+$/u, "") : trimmed;
}

function resolveAgentWorkingDir(terminal: HerdrTerminal | null): string | null {
  if (terminal === null) return null;
  const fgCwd = terminal.foreground?.cwd.trim();
  if (fgCwd !== undefined && fgCwd.length > 0) return fgCwd;
  const termCwd = terminal.cwd.trim();
  return termCwd.length > 0 ? termCwd : null;
}

class AgentSlashCommandsServiceImpl implements AgentSlashCommandsService {
  private readonly options: AgentSlashCommandsServiceOptions;
  private readonly cacheTtlMs: number;
  private readonly now: () => Date;
  private readonly probeClaude: (
    options: ProbeClaudeSlashCommandsOptions,
  ) => Promise<ProbeClaudeSlashCommandsResult>;
  private readonly cache = new Map<string, CacheEntry>();
  private readonly inflight = new Map<string, Promise<ListAgentSlashCommandsResult>>();
  private nextProbeSeq = 0;

  constructor(options: AgentSlashCommandsServiceOptions) {
    this.options = options;
    this.cacheTtlMs = options.cacheTtlMs ?? SLASH_COMMANDS_CACHE_TTL_MS;
    this.now = options.now ?? (() => new Date());
    this.probeClaude = options.probeClaude ?? probeClaudeSlashCommands;
  }

  private async runProbeAndCache(params: {
    readonly cacheKey: string;
    readonly seq: number;
    readonly machineName: string | null;
    readonly machineCode: MachineCode;
    readonly cwd: string;
  }): Promise<ListAgentSlashCommandsResult> {
    const res = await this.probeClaude({
      herdrClient: this.options.herdrClient,
      machineName: params.machineName,
      machineCode: params.machineCode,
      cwd: params.cwd,
      timeoutSeconds: this.options.probeTimeoutSeconds,
      logger: this.options.logger,
      ...(this.options.homeDir !== undefined ? { homeDir: this.options.homeDir } : {}),
    });
    if (!res.ok) return res;

    const fetchedAtMs = this.now().getTime();
    const output: ListAgentSlashCommandsOutput = {
      supported: true,
      commands: [...res.commands],
      fetchedAt: new Date(fetchedAtMs).toISOString(),
    };
    const existing = this.cache.get(params.cacheKey);
    if (existing === undefined || params.seq >= existing.seq) {
      this.cache.set(params.cacheKey, { fetchedAtMs, seq: params.seq, output });
    }
    return { ok: true, output };
  }

  async listSlashCommands(
    input: ListAgentSlashCommandsInput,
  ): Promise<ListAgentSlashCommandsResult> {
    const runtime = this.options.boardService.getAgentRuntime(input.agentId);
    if (runtime === null) {
      return { ok: false, code: "AGENT_NOT_FOUND", agentId: input.agentId };
    }
    if (runtime.summary.provider !== "claude_code") {
      return {
        ok: true,
        output: { supported: false, commands: [], fetchedAt: null },
      };
    }
    const { machineCode, hcMachineName, machineConnected } = runtime.machineInfo;
    if (
      !machineConnected ||
      runtime.summary.machineReachable === false ||
      (machineCode !== LOCAL_MACHINE_CODE && hcMachineName === null)
    ) {
      return { ok: false, code: "MACHINE_UNREACHABLE", machineCode };
    }
    const cwd = resolveAgentWorkingDir(runtime.terminal);
    if (cwd === null) {
      return {
        ok: false,
        code: "SLASH_COMMANDS_UNAVAILABLE",
        reason: "terminal_cwd_unavailable",
      };
    }

    const cacheKey = `${machineCode}\0${normalizeCwdKey(cwd)}`;
    const nowMs = this.now().getTime();
    if (input.refresh !== true) {
      const cached = this.cache.get(cacheKey);
      if (cached !== undefined && nowMs - cached.fetchedAtMs < this.cacheTtlMs) {
        return { ok: true, output: cached.output };
      }
      const pending = this.inflight.get(cacheKey);
      if (pending !== undefined) {
        return pending;
      }
    }

    this.nextProbeSeq += 1;
    const probePromise = this.runProbeAndCache({
      cacheKey,
      seq: this.nextProbeSeq,
      machineName: hcMachineName,
      machineCode,
      cwd,
    });
    this.inflight.set(cacheKey, probePromise);
    try {
      return await probePromise;
    } finally {
      if (this.inflight.get(cacheKey) === probePromise) {
        this.inflight.delete(cacheKey);
      }
    }
  }
}

export function createAgentSlashCommandsService(
  options: AgentSlashCommandsServiceOptions,
): AgentSlashCommandsService {
  return new AgentSlashCommandsServiceImpl(options);
}
