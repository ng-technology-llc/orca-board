import {
  LOCAL_MACHINE_CODE,
  type AgentId,
  type AgentIsolationMode,
  type AgentSummary,
  type MachineCode,
  type ProjectSummary,
} from "@orca-board/contract";
import type { HerdrMachineState, HerdrMachineView } from "../adapters/herdr-types.ts";
import type { RemoteMachineSanitizerEntry } from "../adapters/log-sanitizer.ts";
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
  readonly host: string;
  readonly target: string;
  readonly state: HerdrMachineState;
}

export interface PublishedEntry {
  readonly summary: AgentSummary;
  readonly project: ProjectSummary;
}

export interface MachineSyncDiff {
  readonly removedCodes: readonly MachineCode[];
  readonly reconnectedCodes: readonly MachineCode[];
  readonly renamedCodes: readonly MachineCode[];
  readonly sanitizerEntries: readonly RemoteMachineSanitizerEntry[];
}

export class MachineRegistry {
  private readonly store: StoragePort;
  private readonly machinesByCode = new Map<MachineCode, MachineRuntimeInfo>();
  private readonly machinesByName = new Map<string, MachineRuntimeInfo>();

  constructor(store: StoragePort) {
    this.store = store;
  }

  private upsertMachine(
    machine: HerdrMachineView,
    nowIso: string,
    reconnectedCodes: MachineCode[],
    renamedCodes: MachineCode[],
  ): MachineCode {
    const hcSession = machine.session ?? "";
    const code = this.store.ensureMachineCode({
      hcMachineId: machine.id,
      hcSession,
      hcName: machine.name,
      nowIso,
    });
    const prev = this.machinesByCode.get(code);
    if (prev !== undefined && prev.hcMachineName !== machine.name) {
      this.machinesByName.delete(prev.hcMachineName);
      renamedCodes.push(code);
    }
    if (prev !== undefined && prev.state !== "connected" && machine.state === "connected") {
      reconnectedCodes.push(code);
    }
    const nextInfo: MachineRuntimeInfo = {
      machineCode: code,
      hcMachineName: machine.name,
      hcMachineId: machine.id,
      hcSession,
      host: machine.host,
      target: machine.target,
      state: machine.state,
    };
    this.machinesByCode.set(code, nextInfo);
    this.machinesByName.set(machine.name, nextInfo);
    return code;
  }

  private pruneAbsentMachines(seenCodes: ReadonlySet<MachineCode>): MachineCode[] {
    const removedCodes: MachineCode[] = [];
    for (const [code, info] of [...this.machinesByCode.entries()]) {
      if (!seenCodes.has(code)) {
        this.machinesByCode.delete(code);
        this.machinesByName.delete(info.hcMachineName);
        removedCodes.push(code);
      }
    }
    return removedCodes;
  }

  sync(
    machines: readonly HerdrMachineView[],
    nowIso: string,
    pruneMissing: boolean,
  ): MachineSyncDiff {
    const seenCodes = new Set<MachineCode>();
    const reconnectedCodes: MachineCode[] = [];
    const renamedCodes: MachineCode[] = [];
    for (const machine of machines) {
      seenCodes.add(this.upsertMachine(machine, nowIso, reconnectedCodes, renamedCodes));
    }
    const removedCodes = pruneMissing ? this.pruneAbsentMachines(seenCodes) : [];
    const sanitizerEntries: RemoteMachineSanitizerEntry[] = [
      ...this.machinesByCode.values(),
    ].map((info) => ({
      machineCode: info.machineCode,
      name: info.hcMachineName,
      host: info.host,
      target: info.target,
    }));
    return { removedCodes, reconnectedCodes, renamedCodes, sanitizerEntries };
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
    if (info === undefined) return null;
    return {
      machineCode: info.machineCode,
      hcMachineName: info.hcMachineName,
      machineConnected: info.state === "connected",
    };
  }

  getByCode(code: MachineCode): MachineRuntimeInfo | undefined {
    return this.machinesByCode.get(code);
  }

  list(): readonly MachineRuntimeInfo[] {
    return [...this.machinesByCode.values()];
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
    if (project === null) continue;
    const roleRecord = store.roleRuntime.getRoleInstanceByAgentId(record.agentId);
    const roleIsolationMode = roleRecord?.roleInstance.isolationMode;
    const isolationMode: AgentIsolationMode | undefined =
      record.machineCode === LOCAL_MACHINE_CODE
        ? roleIsolationMode === "owner_account_degraded"
          ? "owner_account_degraded"
          : "owner_account_manual"
        : roleIsolationMode;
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
      ...(isolationMode !== undefined ? { isolationMode } : {}),
    };
    restored.push({ agentId: record.agentId, entry: { summary, project } });
  }
  return restored;
}
