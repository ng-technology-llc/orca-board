import {
  CapabilityNameSchema,
  parseJson,
  type IsolationCheckItem,
  type IsolationStatusOutput,
  type MachineAccountKind,
  type MachineCode,
} from "@orca-board/contract";
import type { MachineRuntimeInfo } from "../board-machine-registry.ts";
import { runFailClosedCheck } from "./fail-closed.ts";
import type {
  CreateIsolationServiceOptions,
  IsolationCheckResult,
  IsolationService,
  LoopbackProbeServerHandle,
  ManualIsolationCheckResult,
  ResolveLaunchTargetResult,
} from "./isolation-types.ts";
import {
  findConnectedAiAccountMachine,
  resolveIsolatedLaunchTarget,
} from "./launch-gate.ts";
import {
  classifyMachineAccountKind,
  extractLocalSudoAiUser,
  isLocalAiAccountMachine,
  type MachineKindDescriptor,
} from "./machine-classifier.ts";
import { inspectPublicTmpHygiene } from "./owner-host-inspector.ts";
import {
  applyOwnerSideFirewallOverrides,
  buildIsolationProbeSpec,
  buildStatusFromChecks,
  buildUnconfiguredStatus,
  evaluateOwnerSideFirewallChecks,
} from "./probe-eval.ts";
import {
  REMOTE_ISOLATION_PROBE_SCRIPT,
  RemoteIsolationProbeOutputSchema,
} from "./probe-script.ts";

export type {
  CreateIsolationServiceOptions,
  IsolationService,
};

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
    return findConnectedAiAccountMachine({
      machines: this.options.boardService.listMachineStates(),
      configuredAiMachine: this.options.configuredAiMachine,
      classifyMachine: (desc) => this.classifyMachineAccountKind(desc),
    });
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

  private resolveFirewallChecks(params: {
    readonly baseChecks: readonly IsolationCheckItem[];
    readonly probeServer: LoopbackProbeServerHandle | null;
    readonly privateProbeTargets: readonly { readonly host: string; readonly port: number }[];
    readonly isRemoteHost: boolean;
    readonly machineTarget: string | null;
  }): Promise<readonly IsolationCheckItem[]> | readonly IsolationCheckItem[] {
    if (!params.isRemoteHost && this.options.runOwnerSideTcpProbe !== undefined) {
      return evaluateOwnerSideFirewallChecks({
        checks: params.baseChecks,
        probeServer: params.probeServer,
        privateProbeTargets: params.privateProbeTargets,
        aiUser: params.machineTarget !== null ? extractLocalSudoAiUser(params.machineTarget) : null,
        runOwnerSideTcpProbe: this.options.runOwnerSideTcpProbe,
        ...(this.options.env !== undefined ? { env: this.options.env } : {}),
      });
    }
    return applyOwnerSideFirewallOverrides(params.baseChecks, params.probeServer);
  }

  private async runRemoteAndOwnerProbes(params: {
    readonly machineCode: MachineCode;
    readonly hcMachineName: string;
    readonly probeServer: LoopbackProbeServerHandle | null;
    readonly tmpItem: IsolationCheckItem;
  }): Promise<IsolationStatusOutput> {
    const machineInfo = this.options.boardService
      .listMachineStates()
      .find((m) => m.machineCode === params.machineCode);
    const isRemoteHost =
      machineInfo !== undefined &&
      !isLocalAiAccountMachine(machineInfo, this.options.localHostname);
    const spec = buildIsolationProbeSpec(this.options, params.probeServer, isRemoteHost);
    const execRes = await this.options.herdrClient.execOnMachine({
      machineName: params.hcMachineName,
      machineCode: params.machineCode,
      argv: ["node", "-e", REMOTE_ISOLATION_PROBE_SCRIPT],
      inputBase64: Buffer.from(JSON.stringify(spec), "utf8").toString("base64"),
      timeoutSeconds: Math.max(this.options.remoteExecTimeoutSeconds, 10),
    });
    if (execRes.timed_out || execRes.code !== 0) {
      return this.recordFailedProbe(params.machineCode, params.hcMachineName, params.tmpItem, "probe_exec_failed");
    }
    const parsed = parseJson(
      Buffer.from(execRes.stdout, "base64").toString("utf8"),
      RemoteIsolationProbeOutputSchema,
    );
    const checks = await this.resolveFirewallChecks({
      baseChecks: [...parsed.checks, params.tmpItem],
      probeServer: params.probeServer,
      privateProbeTargets: spec.privateProbeTargets,
      isRemoteHost,
      machineTarget: machineInfo?.target ?? null,
    });
    const status = buildStatusFromChecks({
      nowIso: this.now().toISOString(),
      machineCode: params.machineCode,
      hcMachineName: params.hcMachineName,
      checks,
    });
    this.commitStatus(status);
    this.options.logger.operation("isolation_self_check_completed", {
      machineCode: params.machineCode,
      passed: status.selfCheckPassed,
      failedCheckName: status.failedCheckName,
    });
    return status;
  }

  private async executeProbeForMachine(
    machineCode: MachineCode,
    hcMachineName: string,
  ): Promise<IsolationStatusOutput> {
    const tmpItem = await runFailClosedCheck("public_tmp_hygiene", () => {
      const tmpCheck = inspectPublicTmpHygiene(this.options.hostInspectorDeps);
      return { passed: tmpCheck.ok, code: tmpCheck.code };
    });
    let probeServer: LoopbackProbeServerHandle | null = null;
    try {
      probeServer =
        this.options.openLoopbackProbeServer !== undefined
          ? await this.options.openLoopbackProbeServer()
          : null;
      return await this.runRemoteAndOwnerProbes({ machineCode, hcMachineName, probeServer, tmpItem });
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
    const result = await resolveIsolatedLaunchTarget({
      requestedMachine: params.requestedMachine,
      allowUnisolatedFallback: params.allowUnisolatedFallback,
      machines: this.options.boardService.listMachineStates(),
      registeredMachines: this.options.listRegisteredMachines?.() ?? [],
      configuredAiMachine: this.options.configuredAiMachine,
      classifyMachine: (desc) => this.classifyMachineAccountKind(desc),
      checkAiAccountMachine: (target) => this.checkAiAccountMachine(target),
      defaultFailedCheckName: CapabilityNameSchema.parse("owner_loopback_port_blocked"),
    });
    if (!result.ok) return result;
    return {
      ok: true,
      machineCode: result.target.machineCode,
      hcMachineName: result.target.hcMachineName,
      accountKind: result.target.accountKind,
      isolationMode: result.target.isolationMode,
      isLocalAiAccount:
        result.target.accountKind === "ai_account" && result.target.info !== null
          ? isLocalAiAccountMachine(result.target.info, this.options.localHostname)
          : false,
    };
  }
}

export function createIsolationService(options: CreateIsolationServiceOptions): IsolationService {
  return new IsolationServiceImpl(options);
}
