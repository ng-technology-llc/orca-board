import type { RoleCharterBundle } from "@orca-board/charters";
import type {
  AgentId,
  AgentProvider,
  CapabilityName,
  Identity,
  ListQuotaInput,
  ListQuotaOutput,
  ListRolesInput,
  ListRolesOutput,
  MachineAccountKind,
  MachineCode,
  ProjectId,
  RoleHandoffReason,
  RoleInstance,
  RoleInstanceId,
  RoleKind,
  SpawnRoleInput,
  SpawnRoleOutput,
  StopRoleInput,
  StopRoleOutput,
  WorkGroupId,
} from "@orca-board/contract";
import type { AccountPoolQuotaPort } from "../../../adapters/account-pool-quota.ts";
import type { ServerConfig } from "../../../adapters/config.ts";
import type { HerdrDispatchPort } from "../../../adapters/herdr-dispatch.ts";
import type { HerdrClientPort } from "../../../adapters/herdr-types.ts";
import type { ServerLogger } from "../../../adapters/logger.ts";
import type { StoragePort } from "../../../adapters/sqlite-store.ts";
import type { AuthService } from "../../auth-service.ts";
import type { BoardService } from "../../board-service.ts";
import type { HubRoleRuntimePort } from "../hub-types.ts";

export type RoleRuntimeError =
  | { readonly ok: false; readonly code: "WORK_GROUP_NOT_FOUND"; readonly workGroupId: WorkGroupId }
  | { readonly ok: false; readonly code: "ROLE_INSTANCE_NOT_FOUND"; readonly roleInstanceId: RoleInstanceId }
  | { readonly ok: false; readonly code: "ROLE_CONCURRENCY_LIMIT_REACHED"; readonly role: RoleKind; readonly limit: number }
  | { readonly ok: false; readonly code: "PROVIDER_CAPABILITY_MISSING"; readonly provider: AgentProvider; readonly role: RoleKind; readonly missingCapability: CapabilityName }
  | { readonly ok: false; readonly code: "CROSS_PROVIDER_REQUIRED"; readonly role: RoleKind; readonly conflictingProvider: AgentProvider }
  | { readonly ok: false; readonly code: "ISOLATION_CHECK_FAILED"; readonly machineCode: MachineCode; readonly checkName: CapabilityName }
  | { readonly ok: false; readonly code: "OWNER_ACCOUNT_DEGRADED_REQUIRED"; readonly machineCode: MachineCode }
  | { readonly ok: false; readonly code: "QUOTA_POOL_EXHAUSTED"; readonly provider: AgentProvider }
  | { readonly ok: false; readonly code: "MACHINE_UNREACHABLE"; readonly machineCode: MachineCode }
  | { readonly ok: false; readonly code: "PROJECT_DIRECTORY_NOT_FOUND"; readonly projectId: ProjectId; readonly machineCode: MachineCode };

export type SpawnRoleResult =
  | { readonly ok: true; readonly output: SpawnRoleOutput }
  | RoleRuntimeError;

export type StopRoleResult =
  | { readonly ok: true; readonly output: StopRoleOutput }
  | RoleRuntimeError;

interface IsolationCheckResult {
  readonly ok: boolean;
  readonly failedCheckName?: CapabilityName;
}

export interface IsolationCheckerPort {
  checkAiAccountMachine(params: {
    readonly machineCode: MachineCode;
    readonly hcMachineName: string;
  }): Promise<IsolationCheckResult>;
  classifyMachineAccountKind?(params: {
    readonly machineCode: MachineCode;
    readonly hcMachineName: string | null;
    readonly host: string | null;
  }): MachineAccountKind;
}

export interface RoleTranscriptSourcePort {
  readTranscriptText(params: {
    readonly agentId: AgentId;
    readonly provider: AgentProvider;
    readonly machineCode: MachineCode;
    readonly hcMachineName: string | null;
    readonly window?: "tail" | "head_and_tail";
  }): Promise<string | null>;
  readAuxiliaryTextFile?(params: {
    readonly location: "local" | "remote";
    readonly machineName: string | null;
    readonly filePath: string;
  }): Promise<string | null>;
}

export interface SpawnRoleExtraContext {
  readonly cwd?: string;
  readonly roleSlotKey?: string;
  readonly excludedSlots?: ReadonlySet<number>;
  readonly requireAccountSwitch?: boolean;
  readonly refreshQuota?: boolean;
  readonly handoffSummary?: string;
  readonly planSummary?: string | null;
  readonly progressNote?: string | null;
  readonly charterOverride?: Partial<RoleCharterBundle>;
}

export interface VerifyRoleModelOutcome {
  readonly status: "pending" | "matched" | "mismatched_restarted" | "mismatched_exhausted";
  readonly expectedModel: string;
  readonly actualModel: string | null;
  readonly blacklistedSlot: number | null;
  readonly replacementRoleInstance: RoleInstance | null;
}

export interface QuotaFailoverOutcome {
  readonly status: "restarted" | "exhausted" | "not_found";
  readonly previousRoleInstanceId: RoleInstanceId;
  readonly replacementRoleInstance: RoleInstance | null;
  readonly handoffSummary: string | null;
}

export interface HubRoleRuntimeService extends HubRoleRuntimePort {
  spawnRole(
    input: SpawnRoleInput,
    extra?: SpawnRoleExtraContext,
  ): Promise<SpawnRoleResult>;
  stopRole(input: StopRoleInput): Promise<StopRoleResult>;
  listRoles(identity: Identity, filter: ListRolesInput): ListRolesOutput;
  listQuota(input: ListQuotaInput): Promise<ListQuotaOutput>;
  verifyRoleModelAfterFirstTurn(
    roleInstanceId: RoleInstanceId,
  ): Promise<VerifyRoleModelOutcome>;
  handleRoleQuotaExhausted(
    roleInstanceId: RoleInstanceId,
    context?: {
      readonly planSummary?: string | null;
      readonly progressNote?: string | null;
      readonly reason?: RoleHandoffReason;
    },
  ): Promise<QuotaFailoverOutcome>;
  detectRoleQuotaExhaustedSignal(roleInstanceId: RoleInstanceId): Promise<boolean>;
  close(): void;
}

export interface CreateHubRoleRuntimeOptions {
  readonly herdrDispatch: HerdrDispatchPort;
  readonly herdrClient: HerdrClientPort;
  readonly boardService: BoardService;
  readonly authService: AuthService;
  readonly store: StoragePort;
  readonly logger: ServerLogger;
  readonly loadLiveConfig: () => Pick<ServerConfig, "models" | "providers" | "isolation" | "hub" | "herdr" | "paths">;
  readonly getLocalApiBaseUrl: () => string;
  readonly resolveProjectCwd?: (projectId: ProjectId, machineCode: MachineCode) => string | null;
  readonly quotaAdapter?: AccountPoolQuotaPort;
  readonly isolationChecker?: IsolationCheckerPort;
  readonly transcriptSource?: RoleTranscriptSourcePort;
  readonly loadCharter?: (role: RoleKind) => Partial<RoleCharterBundle> | undefined;
  readonly homeDir?: string;
  readonly now?: () => Date;
}
