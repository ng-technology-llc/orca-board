import type {
  CapabilityName,
  IsolationStatusOutput,
  MachineAccountKind,
  MachineCode,
  RoleIsolationMode,
} from "@orca-board/contract";
import type { HerdrClientPort } from "../../adapters/herdr-types.ts";
import type { ServerLogger } from "../../adapters/logger.ts";
import type { OwnerSideTcpProbeFn } from "../../adapters/process-tree.ts";
import type { IsolationStoragePort } from "../../adapters/sqlite-isolation.ts";
import type { BoardService } from "../board-service.ts";
import type { MachineKindDescriptor } from "./machine-classifier.ts";

export interface RegisteredMachineSummary {
  readonly machineCode: MachineCode;
  readonly lastHcName: string | null;
}
import type { HostProbeTarget, OwnerHostInspectorDeps } from "./owner-host-inspector.ts";

export interface LoopbackProbeServerHandle {
  readonly host: "127.0.0.1";
  readonly port: number;
  readonly ipv6Port?: number | null;
  readonly ipv6Available?: boolean;
  readonly lanTargets?: readonly HostProbeTarget[];
  hasReceivedLoopbackConnection?(): boolean;
  hasReceivedLanConnection?(): boolean;
  close(): Promise<void>;
}

export interface IsolationCheckResult {
  readonly ok: boolean;
  readonly failedCheckName?: CapabilityName;
}

/**
 * Capability port consumed by hub role runtime (#110 / PR #159) and `orca run`
 * to classify machines and gate launches on live ADR 0018 isolation checks.
 */
interface IsolationCheckerPort {
  checkAiAccountMachine(params: {
    readonly machineCode: MachineCode;
    readonly hcMachineName: string;
  }): Promise<IsolationCheckResult>;
  classifyMachineAccountKind(params: MachineKindDescriptor): MachineAccountKind;
}

export type ResolveLaunchTargetError =
  | { readonly ok: false; readonly code: "MACHINE_NOT_FOUND"; readonly machine: string }
  | { readonly ok: false; readonly code: "MACHINE_UNREACHABLE"; readonly machineCode: MachineCode }
  | {
      readonly ok: false;
      readonly code: "ISOLATION_CHECK_FAILED";
      readonly machineCode: MachineCode;
      readonly checkName: CapabilityName;
    }
  | {
      readonly ok: false;
      readonly code: "OWNER_ACCOUNT_DEGRADED_REQUIRED";
      readonly machineCode: MachineCode;
    };

export type ResolveLaunchTargetResult =
  | {
      readonly ok: true;
      readonly machineCode: MachineCode;
      readonly hcMachineName: string | null;
      readonly accountKind: MachineAccountKind;
      readonly isolationMode: RoleIsolationMode;
      readonly isLocalAiAccount: boolean;
    }
  | ResolveLaunchTargetError;

export type ManualIsolationCheckResult =
  | { readonly ok: true; readonly output: IsolationStatusOutput }
  | { readonly ok: false; readonly code: "MACHINE_UNREACHABLE"; readonly machineCode: MachineCode };

export interface IsolationService extends IsolationCheckerPort {
  getStatus(): IsolationStatusOutput;
  runStartupCheck(): Promise<IsolationStatusOutput>;
  runManualCheck(machineCode?: MachineCode): Promise<ManualIsolationCheckResult>;
  resolveLaunchTarget(params: {
    readonly requestedMachine?: string;
    readonly allowUnisolatedFallback: boolean;
  }): Promise<ResolveLaunchTargetResult>;
}

export interface CreateIsolationServiceOptions {
  readonly boardService: BoardService;
  readonly herdrClient: HerdrClientPort;
  readonly logger: ServerLogger;
  readonly homeDir: string;
  readonly ownerCredentialPath?: string;
  readonly privateGitleaksConfigPath: string;
  readonly getBackendPort: () => number;
  readonly configuredAiMachine?: string;
  readonly listRegisteredMachines?: () => readonly RegisteredMachineSummary[];
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly localHostname?: string;
  readonly remoteExecTimeoutSeconds: number;
  readonly openLoopbackProbeServer?: () => Promise<LoopbackProbeServerHandle>;
  readonly runOwnerSideTcpProbe?: OwnerSideTcpProbeFn;
  readonly hostInspectorDeps?: OwnerHostInspectorDeps;
  readonly isolationStore?: IsolationStoragePort;
  readonly onStatusChanged?: (status: IsolationStatusOutput) => void;
  readonly backendPid?: number;
  readonly now?: () => Date;
}
