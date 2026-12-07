import type { DatabaseSync } from "node:sqlite";
import type { RoleEffortLevel } from "@orca-board/charters";
import {
  AgentIdSchema, AgentProviderSchema, MachineCodeSchema, ModelNameSchema,
  ModelVerificationStatusSchema, ProjectIdSchema, QuotaProviderSchema,
  RoleInstanceIdSchema, RoleInstanceSchema, RoleIsolationModeSchema,
  RoleKindSchema, RoleLifecycleStateSchema, TerminalIdSchema, WorkGroupIdSchema,
  parseJson,
  type AgentId, type ModelVerificationStatus, type QuotaProvider,
  type RoleInstance, type RoleInstanceId, type RoleLifecycleState,
} from "@orca-board/contract";
import { z } from "zod";

const RoleEffortSchema = z.enum(["low", "medium", "high", "max"]);
const ExhaustedSlotsSchema = z.array(z.number().int().min(1).max(10000));

export interface StoredRoleInstanceRecord {
  readonly roleInstance: RoleInstance;
  readonly roleSlotKey: string;
  readonly configuredModelRaw: string;
  readonly configuredEffort?: RoleEffortLevel | null;
  readonly exhaustedSlots?: readonly number[];
  readonly workingDir?: string | null;
  readonly stagedLocation: "local" | "remote";
  readonly stagedMachineName: string | null;
  readonly stagedDirPath: string;
  readonly logFilePath: string | null;
  readonly stopFailureFilePath: string | null;
  readonly updatedAt: string;
}

export type UpsertRoleInstanceRecordInput = StoredRoleInstanceRecord;

export interface FallbackBlacklistEntry {
  readonly scopeKey: string;
  readonly provider: QuotaProvider;
  readonly accountSlot: number;
  readonly expectedModel: string;
  readonly actualModel: string;
  readonly blacklistedAt: string;
}

export interface RoleRuntimeStoragePort {
  upsertRoleInstance(input: UpsertRoleInstanceRecordInput): StoredRoleInstanceRecord;
  getRoleInstance(roleInstanceId: RoleInstanceId): StoredRoleInstanceRecord | null;
  getRoleInstanceByAgentId(agentId: AgentId): StoredRoleInstanceRecord | null;
  listRoleInstances(includeStopped: boolean): readonly StoredRoleInstanceRecord[];
  updateRoleVerification(params: {
    readonly roleInstanceId: RoleInstanceId;
    readonly status: ModelVerificationStatus;
    readonly verifiedModel: string;
    readonly updatedAt: string;
  }): StoredRoleInstanceRecord | null;
  updateRoleLifecycle(params: {
    readonly roleInstanceId: RoleInstanceId;
    readonly lifecycleState: RoleLifecycleState;
    readonly stoppedAt: string | null;
    readonly updatedAt: string;
  }): StoredRoleInstanceRecord | null;
  recordAccountFallbackBlacklist(entry: FallbackBlacklistEntry): void;
  listBlacklistedAccountSlots(params: {
    readonly provider: QuotaProvider;
    readonly scopeKey?: string;
  }): readonly number[];
}

const RoleInstanceRowSchema = z.object({
  role_instance_id: RoleInstanceIdSchema,
  role_slot_key: z.string().min(1),
  agent_id: AgentIdSchema,
  terminal_id: TerminalIdSchema,
  machine_code: MachineCodeSchema,
  isolation_mode: RoleIsolationModeSchema,
  project_id: ProjectIdSchema,
  role: RoleKindSchema,
  work_group_id: WorkGroupIdSchema.nullable(),
  issue_number: z.number().int().min(1).nullable(),
  provider: AgentProviderSchema,
  configured_model: ModelNameSchema,
  configured_model_raw: z.string().min(1),
  configured_effort: RoleEffortSchema.nullable(),
  verified_model: ModelNameSchema.nullable(),
  model_verification_status: ModelVerificationStatusSchema,
  account_slot: z.number().int().min(1).max(10000).nullable(),
  exhausted_slots_json: z.string(),
  single_provider_fallback: z.number().int().min(0).max(1),
  lifecycle_state: RoleLifecycleStateSchema,
  wake_count: z.number().int().nonnegative(),
  max_wake_count: z.number().int().min(1),
  bypass_turn_count: z.number().int().nonnegative(),
  max_bypass_turn_count: z.number().int().min(1),
  started_at: z.string(),
  stopped_at: z.string().nullable(),
  working_dir: z.string().nullable(),
  staged_location: z.enum(["local", "remote"]),
  staged_machine_name: z.string().nullable(),
  staged_dir_path: z.string(),
  log_file_path: z.string().nullable(),
  stop_failure_file_path: z.string().nullable(),
  updated_at: z.string(),
});

const BlacklistSlotRowSchema = z.object({
  account_slot: z.number().int().min(1).max(10000),
});

const UPSERT_ROLE_INSTANCE_SQL = `INSERT INTO hub_role_instances (
  role_instance_id, role_slot_key, agent_id, terminal_id, machine_code, isolation_mode,
  project_id, role, work_group_id, issue_number, provider, configured_model, configured_model_raw,
  configured_effort, verified_model, model_verification_status, account_slot, exhausted_slots_json,
  single_provider_fallback, lifecycle_state, wake_count, max_wake_count, bypass_turn_count,
  max_bypass_turn_count, started_at, stopped_at, working_dir, staged_location, staged_machine_name,
  staged_dir_path, log_file_path, stop_failure_file_path, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(role_instance_id) DO UPDATE SET
  role_slot_key = excluded.role_slot_key, agent_id = excluded.agent_id,
  terminal_id = excluded.terminal_id, machine_code = excluded.machine_code,
  isolation_mode = excluded.isolation_mode, configured_effort = excluded.configured_effort,
  verified_model = excluded.verified_model,
  model_verification_status = excluded.model_verification_status, account_slot = excluded.account_slot,
  exhausted_slots_json = excluded.exhausted_slots_json,
  single_provider_fallback = excluded.single_provider_fallback, lifecycle_state = excluded.lifecycle_state,
  wake_count = excluded.wake_count, max_wake_count = excluded.max_wake_count,
  bypass_turn_count = excluded.bypass_turn_count, max_bypass_turn_count = excluded.max_bypass_turn_count,
  stopped_at = excluded.stopped_at, working_dir = excluded.working_dir,
  staged_location = excluded.staged_location,
  staged_machine_name = excluded.staged_machine_name, staged_dir_path = excluded.staged_dir_path,
  log_file_path = excluded.log_file_path, stop_failure_file_path = excluded.stop_failure_file_path,
  updated_at = excluded.updated_at`;

const SELECT_ROLE_BY_ID_SQL =
  "SELECT * FROM hub_role_instances WHERE role_instance_id = ?";
const SELECT_ROLE_BY_AGENT_SQL =
  "SELECT * FROM hub_role_instances WHERE agent_id = ? ORDER BY started_at DESC LIMIT 1";
const SELECT_ALL_ROLES_SQL =
  "SELECT * FROM hub_role_instances ORDER BY started_at DESC, role_instance_id ASC";
const SELECT_ACTIVE_ROLES_SQL =
  "SELECT * FROM hub_role_instances WHERE lifecycle_state IN ('starting', 'running', 'stopping') ORDER BY started_at DESC, role_instance_id ASC";
const UPDATE_ROLE_VERIFICATION_SQL =
  "UPDATE hub_role_instances SET model_verification_status = ?, verified_model = ?, updated_at = ? WHERE role_instance_id = ?";
const UPDATE_ROLE_LIFECYCLE_SQL =
  "UPDATE hub_role_instances SET lifecycle_state = ?, stopped_at = ?, updated_at = ? WHERE role_instance_id = ?";
const UPSERT_BLACKLIST_SQL = `INSERT INTO hub_account_fallback_blacklist (
  scope_key, provider, account_slot, expected_model, actual_model, blacklisted_at
) VALUES (?, ?, ?, ?, ?, ?)
ON CONFLICT(scope_key, provider, account_slot) DO UPDATE SET
  expected_model = excluded.expected_model, actual_model = excluded.actual_model,
  blacklisted_at = excluded.blacklisted_at`;
const SELECT_BLACKLIST_BY_SCOPE_SQL =
  "SELECT DISTINCT account_slot FROM hub_account_fallback_blacklist WHERE provider = ? AND scope_key = ? ORDER BY account_slot ASC";
const SELECT_BLACKLIST_ALL_SCOPES_SQL =
  "SELECT DISTINCT account_slot FROM hub_account_fallback_blacklist WHERE provider = ? ORDER BY account_slot ASC";

function mapRowToRecord(
  row: z.infer<typeof RoleInstanceRowSchema>,
): StoredRoleInstanceRecord {
  const roleInstance = RoleInstanceSchema.parse({
    roleInstanceId: row.role_instance_id, agentId: row.agent_id, terminalId: row.terminal_id,
    machineCode: row.machine_code, isolationMode: row.isolation_mode, projectId: row.project_id,
    role: row.role, workGroupId: row.work_group_id, issueNumber: row.issue_number,
    provider: row.provider, configuredModel: row.configured_model, verifiedModel: row.verified_model,
    modelVerificationStatus: row.model_verification_status, accountSlot: row.account_slot,
    singleProviderFallback: row.single_provider_fallback === 1, lifecycleState: row.lifecycle_state,
    wakeCount: row.wake_count, maxWakeCount: row.max_wake_count,
    bypassTurnCount: row.bypass_turn_count, maxBypassTurnCount: row.max_bypass_turn_count,
    startedAt: row.started_at, stoppedAt: row.stopped_at,
  });
  const exhaustedSlots = parseJson(row.exhausted_slots_json, ExhaustedSlotsSchema);
  return {
    roleInstance, roleSlotKey: row.role_slot_key, configuredModelRaw: row.configured_model_raw,
    configuredEffort: row.configured_effort,
    exhaustedSlots,
    workingDir: row.working_dir,
    stagedLocation: row.staged_location, stagedMachineName: row.staged_machine_name,
    stagedDirPath: row.staged_dir_path, logFilePath: row.log_file_path,
    stopFailureFilePath: row.stop_failure_file_path, updatedAt: row.updated_at,
  };
}

export class SqliteRoleRuntimeRepo implements RoleRuntimeStoragePort {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  upsertRoleInstance(input: UpsertRoleInstanceRecordInput): StoredRoleInstanceRecord {
    const r = input.roleInstance;
    const exhaustedJson = JSON.stringify(input.exhaustedSlots ?? []);
    this.db.prepare(UPSERT_ROLE_INSTANCE_SQL).run(
      r.roleInstanceId, input.roleSlotKey, r.agentId, r.terminalId, r.machineCode, r.isolationMode,
      r.projectId, r.role, r.workGroupId, r.issueNumber, r.provider, r.configuredModel,
      input.configuredModelRaw, input.configuredEffort ?? null, r.verifiedModel,
      r.modelVerificationStatus, r.accountSlot, exhaustedJson,
      r.singleProviderFallback ? 1 : 0, r.lifecycleState, r.wakeCount, r.maxWakeCount,
      r.bypassTurnCount, r.maxBypassTurnCount, r.startedAt, r.stoppedAt, input.workingDir ?? null,
      input.stagedLocation, input.stagedMachineName, input.stagedDirPath, input.logFilePath,
      input.stopFailureFilePath, input.updatedAt,
    );
    const saved = this.getRoleInstance(r.roleInstanceId);
    if (saved === null) {
      throw new Error(`Failed to read back persisted role instance ${r.roleInstanceId}`);
    }
    return saved;
  }

  getRoleInstance(roleInstanceId: RoleInstanceId): StoredRoleInstanceRecord | null {
    const row = this.db.prepare(SELECT_ROLE_BY_ID_SQL).get(roleInstanceId);
    return row === undefined ? null : mapRowToRecord(RoleInstanceRowSchema.parse(row));
  }

  getRoleInstanceByAgentId(agentId: AgentId): StoredRoleInstanceRecord | null {
    const row = this.db.prepare(SELECT_ROLE_BY_AGENT_SQL).get(agentId);
    return row === undefined ? null : mapRowToRecord(RoleInstanceRowSchema.parse(row));
  }

  listRoleInstances(includeStopped: boolean): readonly StoredRoleInstanceRecord[] {
    const rows = includeStopped
      ? this.db.prepare(SELECT_ALL_ROLES_SQL).all()
      : this.db.prepare(SELECT_ACTIVE_ROLES_SQL).all();
    return rows.map((raw) => mapRowToRecord(RoleInstanceRowSchema.parse(raw)));
  }

  updateRoleVerification(params: {
    readonly roleInstanceId: RoleInstanceId;
    readonly status: ModelVerificationStatus;
    readonly verifiedModel: string;
    readonly updatedAt: string;
  }): StoredRoleInstanceRecord | null {
    this.db
      .prepare(UPDATE_ROLE_VERIFICATION_SQL)
      .run(params.status, params.verifiedModel, params.updatedAt, params.roleInstanceId);
    return this.getRoleInstance(params.roleInstanceId);
  }

  updateRoleLifecycle(params: {
    readonly roleInstanceId: RoleInstanceId;
    readonly lifecycleState: RoleLifecycleState;
    readonly stoppedAt: string | null;
    readonly updatedAt: string;
  }): StoredRoleInstanceRecord | null {
    this.db
      .prepare(UPDATE_ROLE_LIFECYCLE_SQL)
      .run(params.lifecycleState, params.stoppedAt, params.updatedAt, params.roleInstanceId);
    return this.getRoleInstance(params.roleInstanceId);
  }

  recordAccountFallbackBlacklist(entry: FallbackBlacklistEntry): void {
    const provider = QuotaProviderSchema.parse(entry.provider);
    this.db
      .prepare(UPSERT_BLACKLIST_SQL)
      .run(
        entry.scopeKey, provider, entry.accountSlot,
        entry.expectedModel, entry.actualModel, entry.blacklistedAt,
      );
  }

  listBlacklistedAccountSlots(params: {
    readonly provider: QuotaProvider;
    readonly scopeKey?: string;
  }): readonly number[] {
    const rows =
      params.scopeKey !== undefined
        ? this.db.prepare(SELECT_BLACKLIST_BY_SCOPE_SQL).all(params.provider, params.scopeKey)
        : this.db.prepare(SELECT_BLACKLIST_ALL_SCOPES_SQL).all(params.provider);
    return rows.map((raw) => BlacklistSlotRowSchema.parse(raw).account_slot);
  }
}
