import {
  LOCAL_MACHINE_CODE,
  parseJson,
  type IsolationCheckItem,
  type IsolationStatusOutput,
  type MachineAccountKind,
  type MachineCode,
} from "@orca-board/contract";
import type { MachineRuntimeInfo } from "../board-machine-registry.ts";
import type {
  CreateIsolationServiceOptions,
  IsolationCheckResult,
  IsolationService,
  LoopbackProbeServerHandle,
  ManualIsolationCheckResult,
  ResolveLaunchTargetResult,
} from "./isolation-types.ts";
import {
  classifyMachineAccountKind,
  isLocalAiAccountMachine,
  type MachineKindDescriptor,
} from "./machine-classifier.ts";
import { inspectPublicTmpHygiene } from "./owner-host-inspector.ts";
import {
  buildIsolationProbeSpec,
  buildStatusFromChecks,
  buildUnconfiguredStatus,
} from "./probe-eval.ts";
import {
  REMOTE_ISOLATION_PROBE_SCRIPT,
  RemoteIsolationProbeOutputSchema,
} from "./probe-script.ts";

export type {
  CreateIsolationServiceOptions,
  IsolationService,
};

type CandidateMachinePick =
  | {
      readonly ok: true;
      readonly machineCode: MachineCode;
      readonly info: MachineRuntimeInfo | null;
      readonly accountKind: MachineAccountKind;
    }
  | { readonly ok: false; readonly code: "MACHINE_NOT_FOUND"; readonly machine: string }
  | { readonly ok: false; readonly code: "MACHINE_UNREACHABLE"; readonly machineCode: MachineCode };

class IsolationServiceImpl implements IsolationService {
  private readonly options: CreateIsolationServiceOptions;
  private readonly now: () => Date;
  private latestStatus: IsolationStatusOutput;
  private loadedPersistedStatus: boolean;

  constructor(options: CreateIsolationServiceOptions) {
    this.options = options;
    this.now = options.now ?? (() => new Date());
    const persisted = options.isolationStore?.getStatus() ?? null;
    if (persisted !== null) {
      this.latestStatus = persisted;
      this.loadedPersistedStatus = true;
    } else {
      this.latestStatus = buildUnconfiguredStatus(this.now().toISOString());
      this.loadedPersistedStatus = false;
    }
  }

  private commitStatus(status: IsolationStatusOutput): IsolationStatusOutput {
    this.latestStatus = status;
    this.loadedPersistedStatus = true;
    this.options.isolationStore?.saveStatus(status);
    this.options.onStatusChanged?.(status);
    return status;
  }

  classifyMachineAccountKind(params: MachineKindDescriptor): MachineAccountKind {
    return classifyMachineAccountKind(params, this.options.configuredAiMachine);
  }

  private findConnectedAiAccountMachine(): MachineRuntimeInfo | null {
    for (const machine of this.options.boardService.listMachineStates()) {
      if (machine.state !== "connected") continue;
      const kind = this.classifyMachineAccountKind({
        machineCode: machine.machineCode,
        hcMachineName: machine.hcMachineName,
        host: machine.host,
      });
      if (kind === "ai_account") return machine;
    }
    return null;
  }

  private recordFailedProbe(
    machineCode: MachineCode,
    hcMachineName: string,
    tmpItem: IsolationCheckItem,
    code: string,
  ): IsolationStatusOutput {
    const status = buildStatusFromChecks({
      nowIso: this.now().toISOString(),
      machineCode,
      hcMachineName,
      checks: [{ name: "owner_loopback_port_blocked", status: "fail", code }, tmpItem],
    });
    return this.commitStatus(status);
  }

  private async executeProbeForMachine(
    machineCode: MachineCode,
    hcMachineName: string,
  ): Promise<IsolationStatusOutput> {
    const tmpCheck = inspectPublicTmpHygiene(this.options.hostInspectorDeps);
    const tmpItem: IsolationCheckItem = {
      name: "public_tmp_hygiene",
      status: tmpCheck.ok ? "pass" : "fail",
      code: tmpCheck.code,
    };
    let probeServer: LoopbackProbeServerHandle | null = null;
    try {
      probeServer =
        this.options.openLoopbackProbeServer !== undefined
          ? await this.options.openLoopbackProbeServer()
          : null;
      const spec = buildIsolationProbeSpec(this.options, probeServer?.port ?? null);
      const execRes = await this.options.herdrClient.execOnMachine({
        machineName: hcMachineName,
        machineCode,
        argv: ["node", "-e", REMOTE_ISOLATION_PROBE_SCRIPT],
        inputBase64: Buffer.from(JSON.stringify(spec), "utf8").toString("base64"),
        timeoutSeconds: Math.max(this.options.remoteExecTimeoutSeconds, 10),
      });
      if (execRes.timed_out || execRes.code !== 0) {
        return this.recordFailedProbe(machineCode, hcMachineName, tmpItem, "probe_exec_failed");
      }
      const parsed = parseJson(execRes.stdout, RemoteIsolationProbeOutputSchema);
      const status = buildStatusFromChecks({
        nowIso: this.now().toISOString(),
        machineCode,
        hcMachineName,
        checks: [...parsed.checks, tmpItem],
      });
      this.commitStatus(status);
      this.options.logger.operation("isolation_self_check_completed", {
        machineCode,
        passed: status.selfCheckPassed,
        failedCheckName: status.failedCheckName,
      });
      return status;
    } catch (err: unknown) {
      this.options.logger.warn("isolation_self_check_error", { machineCode, error: err });
      return this.recordFailedProbe(machineCode, hcMachineName, tmpItem, "probe_exception");
    } finally {
      if (probeServer !== null) {
        await probeServer.close().catch((closeErr: unknown) => {
          this.options.logger.debug("isolation_probe_server_close_failed", { error: closeErr });
        });
      }
    }
  }

  async checkAiAccountMachine(params: {
    readonly machineCode: MachineCode;
    readonly hcMachineName: string;
  }): Promise<IsolationCheckResult> {
    const status = await this.executeProbeForMachine(params.machineCode, params.hcMachineName);
    return status.selfCheckPassed
      ? { ok: true }
      : { ok: false, failedCheckName: status.failedCheckName ?? "owner_loopback_port_blocked" };
  }

  async runStartupCheck(): Promise<IsolationStatusOutput> {
    const aiMachine = this.findConnectedAiAccountMachine();
    if (aiMachine === null) {
      if (
        this.loadedPersistedStatus &&
        this.latestStatus.state === "unisolated_check_failed"
      ) {
        const preserved: IsolationStatusOutput = {
          ...this.latestStatus,
          serverTime: this.now().toISOString(),
          bannerRed: true,
          selfCheckPassed: false,
        };
        this.latestStatus = preserved;
        this.options.onStatusChanged?.(preserved);
        this.options.logger.operation("isolation_startup_preserved_failure", {
          failedCheckName: preserved.failedCheckName,
          failedCount: preserved.checks.filter((c) => c.status === "fail").length,
        });
        return preserved;
      }
      const unconfigured = this.commitStatus(
        buildUnconfiguredStatus(this.now().toISOString()),
      );
      this.options.logger.operation("isolation_startup_unisolated", {
        reason: "ai_account_not_configured",
      });
      return unconfigured;
    }
    return this.executeProbeForMachine(aiMachine.machineCode, aiMachine.hcMachineName);
  }

  async runManualCheck(machineCode?: MachineCode): Promise<ManualIsolationCheckResult> {
    if (machineCode === undefined) return { ok: true, output: await this.runStartupCheck() };
    const found = this.options.boardService.listMachineStates().find((m) => m.machineCode === machineCode);
    if (found === undefined || found.state !== "connected") {
      return { ok: false, code: "MACHINE_UNREACHABLE", machineCode };
    }
    return { ok: true, output: await this.executeProbeForMachine(found.machineCode, found.hcMachineName) };
  }

  getStatus(): IsolationStatusOutput {
    return { ...this.latestStatus, serverTime: this.now().toISOString() };
  }

  async resolveLaunchTarget(params: {
    readonly requestedMachine?: string;
    readonly allowUnisolatedFallback: boolean;
  }): Promise<ResolveLaunchTargetResult> {
    const candidate = this.pickCandidateMachine(params.requestedMachine);
    if (!candidate.ok) return candidate;
    if (candidate.accountKind === "ai_account" && candidate.info !== null) {
      const check = await this.checkAiAccountMachine({
        machineCode: candidate.machineCode,
        hcMachineName: candidate.info.hcMachineName,
      });
      if (!check.ok) {
        return {
          ok: false,
          code: "ISOLATION_CHECK_FAILED",
          machineCode: candidate.machineCode,
          checkName: check.failedCheckName ?? "owner_loopback_port_blocked",
        };
      }
      return {
        ok: true,
        machineCode: candidate.machineCode,
        hcMachineName: candidate.info.hcMachineName,
        accountKind: "ai_account",
        isolationMode: "ai_account",
        isLocalAiAccount: isLocalAiAccountMachine(candidate.info, this.options.localHostname),
      };
    }
    if (!params.allowUnisolatedFallback) {
      return { ok: false, code: "OWNER_ACCOUNT_DEGRADED_REQUIRED", machineCode: candidate.machineCode };
    }
    return {
      ok: true,
      machineCode: candidate.machineCode,
      hcMachineName: candidate.info?.hcMachineName ?? null,
      accountKind: "owner_account",
      isolationMode: "owner_account_degraded",
      isLocalAiAccount: false,
    };
  }

  private pickCandidateMachine(requestedMachine: string | undefined): CandidateMachinePick {
    if (requestedMachine === LOCAL_MACHINE_CODE) {
      return { ok: true, machineCode: LOCAL_MACHINE_CODE, info: null, accountKind: "owner_account" };
    }
    if (requestedMachine !== undefined) {
      const found = this.options.boardService
        .listMachineStates()
        .find((m) => m.machineCode === requestedMachine || m.hcMachineName === requestedMachine);
      if (found === undefined) return { ok: false, code: "MACHINE_NOT_FOUND", machine: requestedMachine };
      if (found.state !== "connected") return { ok: false, code: "MACHINE_UNREACHABLE", machineCode: found.machineCode };
      const kind = this.classifyMachineAccountKind({
        machineCode: found.machineCode,
        hcMachineName: found.hcMachineName,
        host: found.host,
      });
      return { ok: true, machineCode: found.machineCode, info: found, accountKind: kind };
    }
    const aiMachine = this.findConnectedAiAccountMachine();
    return aiMachine !== null
      ? { ok: true, machineCode: aiMachine.machineCode, info: aiMachine, accountKind: "ai_account" }
      : { ok: true, machineCode: LOCAL_MACHINE_CODE, info: null, accountKind: "owner_account" };
  }
}

export function createIsolationService(options: CreateIsolationServiceOptions): IsolationService {
  return new IsolationServiceImpl(options);
}
