import {
  AgentIdSchema,
  TerminalIdSchema,
  type AgentId,
  type MachineCode,
} from "@orca-board/contract";
import type { HerdrSnapshotPayload } from "../adapters/herdr-types.ts";
import type { StoragePort } from "../adapters/sqlite-store.ts";
import { isLocalMachineCode } from "./board-helpers.ts";
import type { MachineRegistry, PublishedEntry } from "./board-machine-registry.ts";
import type { PlainTerminalRegistry } from "./plain-terminal-registry.ts";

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
