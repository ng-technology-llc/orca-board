import {
  GetIsolationStatusOutputSchema,
  LOCAL_MACHINE_CODE,
  MachineIsolationStatusSchema,
  computeOverallIsolationState,
  type GetIsolationStatusOutput,
  type MachineCode,
  type MachineIsolationStatus,
} from "@orca-board/contract";
import type { FrontGateStoragePort } from "../../adapters/front-gate/outbound-types.ts";

const DEFAULT_LOCAL_NO_AI_ACCOUNT_STATUS: MachineIsolationStatus =
  MachineIsolationStatusSchema.parse({
    machineCode: LOCAL_MACHINE_CODE,
    machineLabel: null,
    state: "no_ai_account",
    checkedAt: null,
    failedChecks: [],
    dispatchHalted: false,
  });

function compareMachineCode(a: MachineCode, b: MachineCode): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export class IsolationStatusTracker {
  private readonly store: FrontGateStoragePort | undefined;
  private readonly byMachineCode = new Map<MachineCode, MachineIsolationStatus>();

  constructor(options?: {
    readonly store?: FrontGateStoragePort;
    readonly initialStatuses?: readonly MachineIsolationStatus[];
    readonly nowIso?: string;
  }) {
    this.store = options?.store;
    if (
      options?.initialStatuses !== undefined &&
      options.initialStatuses.length > 0
    ) {
      this.setStatuses(
        options.initialStatuses,
        options.nowIso ?? new Date().toISOString(),
      );
      return;
    }
    const persisted = this.store?.listIsolationStatuses() ?? [];
    if (persisted.length > 0) {
      for (const item of persisted) {
        const parsed = MachineIsolationStatusSchema.parse(item);
        this.byMachineCode.set(parsed.machineCode, parsed);
      }
      return;
    }
    this.byMachineCode.set(
      DEFAULT_LOCAL_NO_AI_ACCOUNT_STATUS.machineCode,
      DEFAULT_LOCAL_NO_AI_ACCOUNT_STATUS,
    );
  }

  getSnapshot(serverTime: string): GetIsolationStatusOutput {
    const machines = [...this.byMachineCode.values()].sort((a, b) =>
      compareMachineCode(a.machineCode, b.machineCode),
    );
    return GetIsolationStatusOutputSchema.parse({
      serverTime,
      overallState: computeOverallIsolationState(machines),
      machines,
    });
  }

  setStatuses(
    statuses: readonly MachineIsolationStatus[],
    updatedAt: string,
  ): void {
    const validated = statuses.map((raw) =>
      MachineIsolationStatusSchema.parse(raw),
    );
    this.store?.replaceIsolationStatuses(validated, updatedAt);
    this.byMachineCode.clear();
    if (validated.length === 0) {
      this.byMachineCode.set(
        DEFAULT_LOCAL_NO_AI_ACCOUNT_STATUS.machineCode,
        DEFAULT_LOCAL_NO_AI_ACCOUNT_STATUS,
      );
      return;
    }
    for (const parsed of validated) {
      this.byMachineCode.set(parsed.machineCode, parsed);
    }
  }

  updateMachineStatus(
    status: MachineIsolationStatus,
    updatedAt: string,
  ): void {
    const parsed = MachineIsolationStatusSchema.parse(status);
    this.store?.upsertIsolationStatus(parsed, updatedAt);
    this.byMachineCode.set(parsed.machineCode, parsed);
  }
}
