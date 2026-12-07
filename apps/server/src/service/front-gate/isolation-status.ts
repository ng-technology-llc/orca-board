import {
  GetIsolationStatusOutputSchema,
  LOCAL_MACHINE_CODE,
  MachineIsolationStatusSchema,
  computeOverallIsolationState,
  type GetIsolationStatusOutput,
  type MachineCode,
  type MachineIsolationStatus,
} from "@orca-board/contract";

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
  private readonly byMachineCode = new Map<MachineCode, MachineIsolationStatus>();

  constructor(initialStatuses?: readonly MachineIsolationStatus[]) {
    if (initialStatuses !== undefined && initialStatuses.length > 0) {
      this.setStatuses(initialStatuses);
    } else {
      this.byMachineCode.set(
        DEFAULT_LOCAL_NO_AI_ACCOUNT_STATUS.machineCode,
        DEFAULT_LOCAL_NO_AI_ACCOUNT_STATUS,
      );
    }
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

  setStatuses(statuses: readonly MachineIsolationStatus[]): void {
    this.byMachineCode.clear();
    if (statuses.length === 0) {
      this.byMachineCode.set(
        DEFAULT_LOCAL_NO_AI_ACCOUNT_STATUS.machineCode,
        DEFAULT_LOCAL_NO_AI_ACCOUNT_STATUS,
      );
      return;
    }
    for (const raw of statuses) {
      const parsed = MachineIsolationStatusSchema.parse(raw);
      this.byMachineCode.set(parsed.machineCode, parsed);
    }
  }

  updateMachineStatus(status: MachineIsolationStatus): void {
    const parsed = MachineIsolationStatusSchema.parse(status);
    this.byMachineCode.set(parsed.machineCode, parsed);
  }
}
