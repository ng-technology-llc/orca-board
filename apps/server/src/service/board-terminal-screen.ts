import {
  AgentIdSchema, LOCAL_MACHINE_CODE,
  type AgentId, type AgentProvider, type AgentSummary, type FrontGateBlockId, type FrontGateChangedEvent,
  type Identity, type IsolationStatusOutput, type ListAgentsOutput, type MachineCode, type MarkAgentReadOutput,
  type ProjectSummary, type QuestionId,
  type QuestionsChangedEvent, type ReadTerminalScreenOutput,
  type Segment6BoardEvent, type TerminalId, type TerminalScreenIncompleteReason,
} from "@orca-board/contract";
import { extractHerdrRpcErrorKind } from "../adapters/herdr-actions.ts";
import type { KnownCommandRule } from "../adapters/config-schema.ts";
import type { HerdrClientPort, HerdrTerminal } from "../adapters/herdr-types.ts";
import type { ServerLogger } from "../adapters/logger.ts";
import type { ProjectResolverPort } from "../adapters/project-resolver.ts";
import type { StoragePort } from "../adapters/sqlite-store.ts";
import { isLocalMachineCode, type TerminalParentLabels } from "./board-helpers.ts";
import type { MachineRegistry, MachineRuntimeInfo, PublishedEntry } from "./board-machine-registry.ts";
import {
  projectFinishedTerminal,
  projectLiveTerminal,
  type ReconcileOutcome,
  type ResolvedMachineTarget,
} from "./board-reconciler.ts";
import type { BoardEventBus } from "./event-bus.ts";
import {
  PlainTerminalRegistry,
  buildDecoratedOwnerProjects,
  handlePlainTerminalReconcile,
} from "./plain-terminal-registry.ts";
import type { WatchTerminalScreenResult } from "./terminal-screen-stream.ts";

export {
  PlainTerminalRegistry,
  buildDecoratedOwnerProjects,
  handlePlainTerminalReconcile,
};

export interface BoardServiceOptions {
  readonly herdrClient: HerdrClientPort;
  readonly projectResolver: ProjectResolverPort;
  readonly store: StoragePort;
  readonly eventBus: BoardEventBus;
  readonly logger: ServerLogger;
  readonly activityThrottleMs: number;
  readonly crashedAgentRetentionHours: number;
  readonly machinePollIntervalMs: number;
  readonly statusClearGraceMs?: number;
  readonly extraKnownCommands?: readonly KnownCommandRule[];
  readonly homeDir?: string;
  readonly now?: () => Date;
}

export type MarkReadResult =
  | { readonly ok: true; readonly output: MarkAgentReadOutput }
  | { readonly ok: false; readonly code: "AGENT_NOT_FOUND" };

export interface BoardService {
  start(): Promise<void>;
  stop(): Promise<void>;
  listAgents(identity: Identity): ListAgentsOutput;
  markAgentRead(agentId: AgentId, upToTurn?: number): MarkReadResult;
  subscribeEvents(afterSeq: number | undefined, signal?: AbortSignal): AsyncGenerator<Segment6BoardEvent, void, void>;
  listMachineStates(): readonly MachineRuntimeInfo[];
  pollMachinesOnce(): Promise<void>;
  pruneExpiredCrashesOnce(): void;
  getAgentRuntime(agentId: AgentId): AgentRuntimeTarget | null;
  getTerminalRuntime(terminalId: TerminalId): TerminalRuntimeTarget | null;
  notifyConversationUpdated(agentId: AgentId, conversationSeq: number): void;
  notifyQuestionsChanged?(changeKind: QuestionsChangedEvent["changeKind"], questionId: QuestionId | null, pendingCount: number): void;
  notifyFrontGateChanged?(changeKind: FrontGateChangedEvent["changeKind"], blockId: FrontGateBlockId | null, pendingCount: number): void;
  refreshAgentIsolation?(agentId: AgentId): void;
  notifyIsolationChanged?(status: IsolationStatusOutput): void;
  onAgentLifecycleChange(listener: AgentLifecycleListener): () => void;
  readTerminalScreen(terminalId: TerminalId, lines?: number): Promise<ReadTerminalScreenResult>;
  watchTerminalScreen(terminalId: TerminalId, signal?: AbortSignal): Promise<WatchTerminalScreenResult>;
}

export interface AgentRuntimeTarget {
  readonly summary: AgentSummary;
  readonly project: ProjectSummary;
  readonly terminal: HerdrTerminal | null;
  readonly hcAddress: string | null;
  readonly machineInfo: ResolvedMachineTarget;
}

export interface TerminalRuntimeTarget {
  readonly terminalId: TerminalId;
  readonly terminal: HerdrTerminal | null;
  readonly hcAddress: string | null;
  readonly machineInfo: ResolvedMachineTarget;
}

export type AgentLifecycleEvent =
  | { readonly kind: "updated"; readonly agentId: AgentId; readonly status: AgentSummary["status"]; readonly statusSince?: string; readonly turnSeq: number }
  | { readonly kind: "terminal_finished"; readonly agentId: AgentId }
  | { readonly kind: "removed"; readonly agentId: AgentId }
  | { readonly kind: "snapshot_reconciled"; readonly liveAgentIds: ReadonlySet<AgentId>; readonly connectedMachines: ReadonlySet<MachineCode>; readonly isInitial: boolean };

export type AgentLifecycleListener = (event: AgentLifecycleEvent) => void;

export type ReadTerminalScreenResult =
  | { readonly ok: true; readonly output: ReadTerminalScreenOutput }
  | { readonly ok: false; readonly code: "TERMINAL_NOT_FOUND"; readonly terminalId: TerminalId }
  | { readonly ok: false; readonly code: "MACHINE_UNREACHABLE"; readonly machineCode: MachineCode };

function resolveRuntimeMachineTarget(
  machines: MachineRegistry,
  machineCode: MachineCode,
  hcAddress: string | null,
): ResolvedMachineTarget {
  if (hcAddress !== null) {
    const fromAddr = machines.resolveForAddress(hcAddress);
    if (fromAddr !== null) return fromAddr;
  }
  const info = machines.getByCode(machineCode);
  return {
    machineCode,
    hcMachineName: info?.hcMachineName ?? null,
    machineConnected: isLocalMachineCode(machineCode) || info?.state === "connected",
  };
}

export function lookupAgentRuntime(params: {
  readonly agentId: AgentId;
  readonly publishedByAgentId: ReadonlyMap<AgentId, PublishedEntry>;
  readonly addressByAgentId: ReadonlyMap<AgentId, string>;
  readonly terminalsByAddress: ReadonlyMap<string, HerdrTerminal>;
  readonly machines: MachineRegistry;
}): AgentRuntimeTarget | null {
  const entry = params.publishedByAgentId.get(params.agentId);
  if (entry === undefined) return null;
  const hcAddress = params.addressByAgentId.get(params.agentId) ?? null;
  const terminal = hcAddress !== null ? (params.terminalsByAddress.get(hcAddress) ?? null) : null;
  return {
    summary: entry.summary,
    project: entry.project,
    terminal,
    hcAddress,
    machineInfo: resolveRuntimeMachineTarget(params.machines, entry.summary.machineCode, hcAddress),
  };
}

export function lookupTerminalRuntime(params: {
  readonly terminalId: TerminalId;
  readonly plainTerminals: PlainTerminalRegistry;
  readonly publishedByAgentId: ReadonlyMap<AgentId, PublishedEntry>;
  readonly addressByAgentId: ReadonlyMap<AgentId, string>;
  readonly terminalsByAddress: ReadonlyMap<string, HerdrTerminal>;
  readonly machines: MachineRegistry;
}): TerminalRuntimeTarget | null {
  const agentId = AgentIdSchema.parse(params.terminalId);
  const plain = params.plainTerminals.get(params.terminalId);
  const agent = params.publishedByAgentId.get(agentId);
  if (plain === undefined && agent === undefined) return null;
  const hcAddress = params.addressByAgentId.get(agentId) ?? null;
  const terminal = hcAddress !== null ? (params.terminalsByAddress.get(hcAddress) ?? null) : null;
  const machineCode = plain?.summary.machineCode ?? agent?.summary.machineCode;
  if (machineCode === undefined) return null;
  return {
    terminalId: params.terminalId,
    terminal,
    hcAddress,
    machineInfo: resolveRuntimeMachineTarget(params.machines, machineCode, hcAddress),
  };
}

export function projectAgentTerminal(params: {
  readonly terminal: HerdrTerminal;
  readonly machineInfo: ResolvedMachineTarget;
  readonly agentId: AgentId;
  readonly terminalId: TerminalId;
  readonly parentLabels: TerminalParentLabels;
  readonly provider: AgentProvider;
  readonly prevSummary: AgentSummary | undefined;
  readonly nowDate: Date;
  readonly crashedAgentRetentionHours: number;
  readonly projectResolver: ProjectResolverPort;
  readonly store: StoragePort;
}): Promise<ReconcileOutcome> {
  if (params.terminal.state === "finished") {
    return projectFinishedTerminal({
      terminal: params.terminal,
      machineInfo: params.machineInfo,
      agentId: params.agentId,
      terminalId: params.terminalId,
      parentLabels: params.parentLabels,
      provider: params.provider,
      nowDate: params.nowDate,
      crashedAgentRetentionHours: params.crashedAgentRetentionHours,
      projectResolver: params.projectResolver,
      store: params.store,
    });
  }
  return projectLiveTerminal({
    terminal: params.terminal,
    machineInfo: params.machineInfo,
    agentId: params.agentId,
    terminalId: params.terminalId,
    parentLabels: params.parentLabels,
    provider: params.provider,
    prevSummary: params.prevSummary,
    nowIso: params.nowDate.toISOString(),
    projectResolver: params.projectResolver,
    store: params.store,
  });
}

function clampDimension(raw: number | undefined, fallback: number): number {
  return Math.max(1, Math.min(1000, Math.floor(raw ?? fallback)));
}

function mapIncompleteReason(why: string | null | undefined): TerminalScreenIncompleteReason {
  return why === "working" || why === "blocked" || why === "error" ? why : "truncated";
}

export async function executeReadTerminalScreen(params: {
  readonly target: TerminalRuntimeTarget | null;
  readonly terminalId: TerminalId;
  readonly lines: number | undefined;
  readonly herdrClient: HerdrClientPort;
  readonly now: () => Date;
}): Promise<ReadTerminalScreenResult> {
  const { target, terminalId } = params;
  if (target === null || target.hcAddress === null) {
    return { ok: false, code: "TERMINAL_NOT_FOUND", terminalId };
  }
  if (
    (target.machineInfo.machineCode !== LOCAL_MACHINE_CODE && !target.machineInfo.machineConnected) ||
    params.herdrClient.readTerminalScreen === undefined
  ) {
    return { ok: false, code: "MACHINE_UNREACHABLE", machineCode: target.machineInfo.machineCode };
  }
  let res;
  try {
    res = await params.herdrClient.readTerminalScreen({
      terminal: target.hcAddress,
      ...(params.lines !== undefined ? { lines: params.lines } : {}),
    });
  } catch (err: unknown) {
    if (extractHerdrRpcErrorKind(err) === "not_found") {
      return { ok: false, code: "TERMINAL_NOT_FOUND", terminalId };
    }
    return { ok: false, code: "MACHINE_UNREACHABLE", machineCode: target.machineInfo.machineCode };
  }
  const incomplete = !res.complete;
  return {
    ok: true,
    output: {
      terminalId,
      serverTime: params.now().toISOString(),
      cols: clampDimension(target.terminal?.cols, 200),
      rows: clampDimension(target.terminal?.rows, 120),
      content: res.text,
      incomplete,
      incompleteReason: incomplete ? mapIncompleteReason(res.why) : null,
    },
  };
}
