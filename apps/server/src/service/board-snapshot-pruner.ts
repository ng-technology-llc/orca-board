import {
  AgentIdSchema,
  TerminalIdSchema,
  type AgentId,
  type AgentProvider,
  type MachineCode,
  type TerminalId,
} from "@orca-board/contract";
import type { HerdrSnapshotPayload, HerdrTerminal } from "../adapters/herdr-types.ts";
import type { ProjectResolverPort } from "../adapters/project-resolver.ts";
import type { StoragePort } from "../adapters/sqlite-store.ts";
import { buildScopedIds, isLocalMachineCode, parseHerdrAddress, type TerminalParentLabels } from "./board-helpers.ts";
import type { MachineRegistry, PublishedEntry } from "./board-machine-registry.ts";
import { isRetainedCrashTerminal, resolveTerminalOwnProject, type ResolvedMachineTarget } from "./board-reconciler.ts";
import type { PlainTerminalRegistry, PrepareTerminalResult, PreparedTerminal, ProjectLineageTracker } from "./plain-terminal-registry.ts";
import type { StatusClearTracker } from "./status-clear-tracker.ts";

const REMOTE_LIST_SAFE_DURATION_MS = 2500;

function canPruneMissingMachine(params: {
  readonly code: MachineCode;
  readonly snapshot: HerdrSnapshotPayload;
  readonly seenMachines: ReadonlySet<MachineCode>;
  readonly machines: MachineRegistry;
}): boolean {
  if (isLocalMachineCode(params.code)) return true;
  const info = params.machines.getByCode(params.code);
  if (info === undefined || info.state !== "connected") return false;
  return (
    params.seenMachines.has(params.code) ||
    (params.snapshot.source !== "missed" &&
      params.snapshot.listDurationMs !== undefined &&
      params.snapshot.listDurationMs < REMOTE_LIST_SAFE_DURATION_MS)
  );
}

function resolveMissingMachineCode(params: {
  readonly agentId: AgentId;
  readonly publishedByAgentId: ReadonlyMap<AgentId, PublishedEntry>;
  readonly plainTerminals: PlainTerminalRegistry;
  readonly store: StoragePort;
  readonly addressByAgentId: ReadonlyMap<AgentId, string>;
  readonly machines: MachineRegistry;
}): MachineCode | undefined {
  const known =
    params.publishedByAgentId.get(params.agentId)?.summary.machineCode ??
    params.plainTerminals.get(TerminalIdSchema.parse(params.agentId))?.summary
      .machineCode ??
    params.store.getAgentRecord(params.agentId)?.machineCode;
  if (known !== undefined) return known;
  const addr = params.addressByAgentId.get(params.agentId);
  return addr !== undefined
    ? params.machines.resolveForAddress(addr)?.machineCode
    : undefined;
}

export function collectConnectedMachines(params: {
  readonly snapshot: HerdrSnapshotPayload;
  readonly seenMachines: ReadonlySet<MachineCode>;
  readonly machines: MachineRegistry;
}): Set<MachineCode> {
  const connected = new Set<MachineCode>(["m1"]);
  for (const m of params.machines.list()) {
    if (
      canPruneMissingMachine({
        code: m.machineCode,
        snapshot: params.snapshot,
        seenMachines: params.seenMachines,
        machines: params.machines,
      })
    ) {
      connected.add(m.machineCode);
    }
  }
  return connected;
}

interface SnapshotPruneContext {
  readonly snapshot: HerdrSnapshotPayload;
  readonly seenAgentIds: ReadonlySet<AgentId>;
  readonly seenMachines: ReadonlySet<MachineCode>;
  readonly publishedByAgentId: ReadonlyMap<AgentId, PublishedEntry>;
  readonly preRestartAgentIds: ReadonlySet<AgentId>;
  readonly addressByAgentId: ReadonlyMap<AgentId, string>;
  readonly plainTerminals: PlainTerminalRegistry;
  readonly store: StoragePort;
  readonly machines: MachineRegistry;
}

function collectSnapshotPruneTargets(params: SnapshotPruneContext): readonly AgentId[] {
  const candidates = new Set<AgentId>([
    ...params.publishedByAgentId.keys(),
    ...params.preRestartAgentIds,
    ...params.addressByAgentId.keys(),
    ...[...params.plainTerminals.keys()].map((t) => AgentIdSchema.parse(t)),
  ]);
  const toPrune: AgentId[] = [];
  for (const agentId of candidates) {
    if (params.seenAgentIds.has(agentId)) continue;
    const code = resolveMissingMachineCode({
      agentId,
      publishedByAgentId: params.publishedByAgentId,
      plainTerminals: params.plainTerminals,
      store: params.store,
      addressByAgentId: params.addressByAgentId,
      machines: params.machines,
    });
    if (
      code !== undefined &&
      canPruneMissingMachine({
        code,
        snapshot: params.snapshot,
        seenMachines: params.seenMachines,
        machines: params.machines,
      })
    ) {
      toPrune.push(agentId);
    }
  }
  return toPrune;
}

export function pruneMissingAfterSnapshotForBoard(
  params: SnapshotPruneContext & { readonly removeMissing: (agentId: AgentId) => void },
): void {
  for (const agentId of collectSnapshotPruneTargets(params)) {
    params.removeMissing(agentId);
  }
}

export async function prepareSnapshotTerminalForBoard(params: {
  readonly terminal: HerdrTerminal;
  readonly machines: MachineRegistry;
  readonly statusClearTracker: StatusClearTracker;
  readonly terminalsByAddress: Map<string, HerdrTerminal>;
  readonly isRecognizedAgent: (terminal: HerdrTerminal) => boolean;
  readonly prepareTerminal: (terminal: HerdrTerminal) => Promise<PrepareTerminalResult>;
  readonly seenAgentIds: Set<AgentId>;
  readonly liveAgentIds: Set<AgentId>;
  readonly seenMachines: Set<MachineCode>;
  readonly preparedList: PreparedTerminal[];
}): Promise<void> {
  const { terminal } = params;
  const info = params.machines.resolveForAddress(terminal.address);
  if (info !== null && params.statusClearTracker.shouldDeferSnapshot(terminal, () => params.isRecognizedAgent(terminal))) {
    params.terminalsByAddress.set(terminal.address, terminal);
    const deferredId = buildScopedIds(info.machineCode, parseHerdrAddress(terminal.address).rawLocalId).agentId;
    params.seenAgentIds.add(deferredId);
    if (terminal.state === "live") params.liveAgentIds.add(deferredId);
    params.seenMachines.add(info.machineCode);
    return;
  }
  const result = await params.prepareTerminal(terminal);
  if (result.status === "unknown_machine") return;
  const agentId = result.status === "removed" ? result.agentId : result.prepared.agentId;
  params.seenAgentIds.add(agentId);
  if (terminal.state === "live") params.liveAgentIds.add(agentId);
  const resolved = info ?? params.machines.resolveForAddress(terminal.address);
  if (resolved !== null) params.seenMachines.add(resolved.machineCode);
  if (result.status === "active") params.preparedList.push(result.prepared);
}

export async function prepareTerminalForBoard(params: {
  readonly terminal: HerdrTerminal;
  readonly getMachineInfo: (address: string) => ResolvedMachineTarget | null;
  readonly syncAndGetMachineInfo: (address: string) => Promise<ResolvedMachineTarget | null>;
  readonly terminalsByAddress: Map<string, HerdrTerminal>;
  readonly addressByAgentId: Map<AgentId, string>;
  readonly preRestartAgentIds: Set<AgentId>;
  readonly statusClearTracker: StatusClearTracker;
  readonly machines: MachineRegistry;
  readonly recognizeProvider: (terminal: HerdrTerminal, agentId: AgentId) => AgentProvider | null;
  readonly nowDate: Date;
  readonly crashedAgentRetentionHours: number;
  readonly projectResolver: ProjectResolverPort;
  readonly lineage: ProjectLineageTracker;
  readonly onFinishedRemove: (agentId: AgentId, terminalId: TerminalId) => void;
}): Promise<PrepareTerminalResult> {
  const { terminal } = params;
  const syncMachineInfo = params.getMachineInfo(terminal.address);
  const machineInfo = syncMachineInfo !== null ? syncMachineInfo : await params.syncAndGetMachineInfo(terminal.address);
  if (machineInfo === null) return { status: "unknown_machine" };
  const { agentId, terminalId } = buildScopedIds(machineInfo.machineCode, parseHerdrAddress(terminal.address).rawLocalId);
  const prevAddr = params.addressByAgentId.get(agentId);
  if (prevAddr !== undefined && prevAddr !== terminal.address) {
    params.statusClearTracker.cancel(prevAddr);
    params.terminalsByAddress.delete(prevAddr);
  }
  params.terminalsByAddress.set(terminal.address, terminal);
  params.addressByAgentId.set(agentId, terminal.address);
  params.preRestartAgentIds.delete(agentId);
  const parentLabels: TerminalParentLabels = params.machines.extractParentLabels(terminal, machineInfo.machineCode);
  const provider = params.recognizeProvider(terminal, agentId);
  const finishedRemove =
    terminal.state === "finished" &&
    (provider === null || !isRetainedCrashTerminal({ terminal, nowDate: params.nowDate, crashedAgentRetentionHours: params.crashedAgentRetentionHours }));
  if (finishedRemove) {
    params.lineage.delete(terminalId);
    params.onFinishedRemove(agentId, terminalId);
    return { status: "removed", agentId };
  }
  const ownProject = await resolveTerminalOwnProject({ terminal, machineInfo, projectResolver: params.projectResolver });
  params.lineage.set(terminalId, ownProject, parentLabels.parentTerminalId);
  return { status: "active", prepared: { terminal, machineInfo, agentId, terminalId, parentLabels, provider } };
}
