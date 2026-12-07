import {
  LOCAL_MACHINE_CODE,
  type AgentId,
  type AgentSummary,
  type MachineCode,
  type ProjectSummary,
} from "@orca-board/contract";
import type { HerdrMachineState, HerdrMachineView } from "../adapters/herdr-types.ts";
import type { StoragePort } from "../adapters/sqlite-store.ts";
import { parseHerdrAddress } from "./board-helpers.ts";
import {
  buildRestoredProject,
  type ResolvedMachineTarget,
} from "./board-reconciler.ts";

export interface MachineRuntimeInfo {
  readonly machineCode: MachineCode;
  readonly hcMachineName: string;
  readonly hcMachineId: string;
  readonly hcSession: string;
  readonly state: HerdrMachineState;
}

export interface PublishedEntry {
  readonly summary: AgentSummary;
  readonly project: ProjectSummary;
}

export class MachineRegistry {
  private readonly store: StoragePort;
  private readonly machinesByName = new Map<string, MachineRuntimeInfo>();

  constructor(store: StoragePort) {
    this.store = store;
  }

  sync(
    machines: readonly HerdrMachineView[],
    nowIso: string,
    pruneMissing: boolean,
  ): readonly MachineCode[] {
    const seenNames = new Set<string>();
    for (const machine of machines) {
      seenNames.add(machine.name);
      const hcSession = machine.session ?? "";
      const code = this.store.ensureMachineCode({
        hcMachineId: machine.id,
        hcSession,
        hcName: machine.name,
        nowIso,
      });
      this.machinesByName.set(machine.name, {
        machineCode: code,
        hcMachineName: machine.name,
        hcMachineId: machine.id,
        hcSession,
        state: machine.state,
      });
    }
    if (!pruneMissing) {
      return [];
    }
    const removedCodes: MachineCode[] = [];
    for (const [name, info] of this.machinesByName.entries()) {
      if (!seenNames.has(name)) {
        this.machinesByName.delete(name);
        removedCodes.push(info.machineCode);
      }
    }
    return removedCodes;
  }

  resolveForAddress(address: string): ResolvedMachineTarget | null {
    const parsed = parseHerdrAddress(address);
    if (parsed.hcMachineName === null) {
      return {
        machineCode: LOCAL_MACHINE_CODE,
        hcMachineName: null,
        machineConnected: true,
      };
    }
    const info = this.machinesByName.get(parsed.hcMachineName);
    if (info === undefined) {
      return null;
    }
    return {
      machineCode: info.machineCode,
      hcMachineName: info.hcMachineName,
      machineConnected: info.state === "connected",
    };
  }

  list(): readonly MachineRuntimeInfo[] {
    return [...this.machinesByName.values()];
  }
}

export function loadActiveCrashEntries(
  store: StoragePort,
  nowIso: string,
): readonly { readonly agentId: AgentId; readonly entry: PublishedEntry }[] {
  const restored: { readonly agentId: AgentId; readonly entry: PublishedEntry }[] = [];
  for (const record of store.listAgentRecords()) {
    if (record.crashExpiresAt === null || record.crashExpiresAt <= nowIso) {
      continue;
    }
    const project = buildRestoredProject(record);
    if (project === null) {
      continue;
    }
    const summary: AgentSummary = {
      id: record.agentId,
      terminalId: record.terminalId,
      machineCode: record.machineCode,
      machineLabel: null,
      projectId: project.id,
      name: record.lastName ?? record.terminalId,
      provider: record.provider,
      status: "error",
      waitingKind: null,
      statusSince: record.crashedAt ?? record.updatedAt,
      activity: null,
      turnSeq: record.readUpToTurn,
    };
    restored.push({ agentId: record.agentId, entry: { summary, project } });
  }
  return restored;
}
