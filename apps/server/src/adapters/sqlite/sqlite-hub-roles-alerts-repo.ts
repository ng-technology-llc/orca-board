import type { DatabaseSync } from "node:sqlite";
import type { AgentId, HubAlert, HubAlertId, WakeRuleId } from "@orca-board/contract";
import {
  HubAlertRowSchema,
  HubRoleRowSchema,
  mapHubAlertRow,
  mapHubRoleRow,
} from "../sqlite-hub-mappers.ts";
import type {
  ListHubAlertsFilter,
  StoredHubRole,
  UpsertHubRoleInput,
} from "../sqlite-hub-types.ts";

const UPSERT_ROLE_SQL = `INSERT INTO hub_roles (
  role_slot_key, project_id, work_group_id, issue_number, role, agent_id, terminal_id,
  desired_state, confirmed_state, started_at, timeout_at,
  wake_count, max_wake_count, bypass_turn_count, max_bypass_turn_count,
  last_observed_turn, expected_hub_turns, active_hub_turn, tripped_reason, tripped_at,
  action_retry_count, next_action_retry_at, instance_generation, spawn_reason,
  allow_unisolated_fallback, waiting_since, wait_warned_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(role_slot_key) DO UPDATE SET
  project_id = excluded.project_id, work_group_id = excluded.work_group_id, issue_number = excluded.issue_number,
  role = excluded.role, agent_id = excluded.agent_id, terminal_id = excluded.terminal_id,
  desired_state = excluded.desired_state, confirmed_state = excluded.confirmed_state,
  started_at = excluded.started_at, timeout_at = excluded.timeout_at,
  wake_count = excluded.wake_count, max_wake_count = excluded.max_wake_count,
  bypass_turn_count = excluded.bypass_turn_count, max_bypass_turn_count = excluded.max_bypass_turn_count,
  last_observed_turn = excluded.last_observed_turn, expected_hub_turns = excluded.expected_hub_turns,
  active_hub_turn = excluded.active_hub_turn, tripped_reason = excluded.tripped_reason, tripped_at = excluded.tripped_at,
  action_retry_count = excluded.action_retry_count, next_action_retry_at = excluded.next_action_retry_at,
  instance_generation = excluded.instance_generation, spawn_reason = excluded.spawn_reason,
  allow_unisolated_fallback = excluded.allow_unisolated_fallback, waiting_since = excluded.waiting_since,
  wait_warned_at = excluded.wait_warned_at, updated_at = excluded.updated_at`;

export class SqliteHubRolesAlertsRepo {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  hasWakeLock(lockKey: string): boolean {
    return this.db.prepare("SELECT 1 AS hit FROM hub_wake_locks WHERE lock_key = ?").get(lockKey) !== undefined;
  }

  insertWakeLock(params: {
    readonly lockKey: string;
    readonly ruleId: WakeRuleId;
    readonly scopeKey: string;
    readonly subjectKey: string;
    readonly roleSlotKey: string;
    readonly createdAt: string;
  }): boolean {
    const res = this.db
      .prepare("INSERT OR IGNORE INTO hub_wake_locks (lock_key, rule_id, scope_key, subject_key, role_slot_key, created_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(params.lockKey, params.ruleId, params.scopeKey, params.subjectKey, params.roleSlotKey, params.createdAt);
    return Number(res.changes) === 1;
  }

  upsertRole(input: UpsertHubRoleInput): StoredHubRole {
    this.db.prepare(UPSERT_ROLE_SQL).run(
      input.roleSlotKey, input.projectId, input.workGroupId, input.issueNumber, input.role,
      input.agentId, input.terminalId, input.desiredState, input.confirmedState,
      input.startedAt, input.timeoutAt, input.wakeCount, input.maxWakeCount,
      input.bypassTurnCount, input.maxBypassTurnCount, input.lastObservedTurn,
      input.expectedHubTurns, input.activeHubTurn ? 1 : 0, input.trippedReason, input.trippedAt,
      input.actionRetryCount, input.nextActionRetryAt, input.instanceGeneration ?? 0,
      input.spawnReason ?? "initial", input.allowUnisolatedFallback === true ? 1 : 0,
      input.waitingSince ?? null, input.waitWarnedAt ?? null, input.updatedAt,
    );
    return mapHubRoleRow(HubRoleRowSchema.parse(this.db.prepare("SELECT * FROM hub_roles WHERE role_slot_key = ?").get(input.roleSlotKey)));
  }

  getRole(roleSlotKey: string): StoredHubRole | null {
    const row = this.db.prepare("SELECT * FROM hub_roles WHERE role_slot_key = ?").get(roleSlotKey);
    return row === undefined ? null : mapHubRoleRow(HubRoleRowSchema.parse(row));
  }

  getRoleByAgentId(agentId: AgentId): StoredHubRole | null {
    const row = this.db.prepare("SELECT * FROM hub_roles WHERE agent_id = ?").get(agentId);
    return row === undefined ? null : mapHubRoleRow(HubRoleRowSchema.parse(row));
  }

  listRoles(): readonly StoredHubRole[] {
    return this.db
      .prepare("SELECT * FROM hub_roles ORDER BY role_slot_key ASC")
      .all()
      .map((raw) => mapHubRoleRow(HubRoleRowSchema.parse(raw)));
  }

  listRolesNeedingStop(): readonly StoredHubRole[] {
    return this.db
      .prepare("SELECT * FROM hub_roles WHERE desired_state = 'stopped' AND confirmed_state = 'running' AND agent_id IS NOT NULL ORDER BY role_slot_key ASC")
      .all()
      .map((raw) => mapHubRoleRow(HubRoleRowSchema.parse(raw)));
  }

  listRolesNeedingRespawn(): readonly StoredHubRole[] {
    return this.db
      .prepare("SELECT * FROM hub_roles WHERE desired_state = 'running' AND confirmed_state IN ('stopped', 'lost') AND tripped_reason IS NULL ORDER BY role_slot_key ASC")
      .all()
      .map((raw) => mapHubRoleRow(HubRoleRowSchema.parse(raw)));
  }

  saveHubAlert(alert: HubAlert): void {
    this.db
      .prepare(`INSERT INTO hub_alerts (alert_id, kind, severity, project_id, work_group_id, issue_number, agent_id, payload_json, created_at, resolved_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(alert_id) DO UPDATE SET severity = excluded.severity, payload_json = excluded.payload_json, resolved_at = excluded.resolved_at`)
      .run(alert.alertId, alert.kind, alert.severity, alert.projectId, alert.workGroupId, alert.issueNumber, alert.agentId, JSON.stringify(alert), alert.createdAt, alert.resolvedAt);
  }

  listHubAlerts(filter?: ListHubAlertsFilter): readonly HubAlert[] {
    const clauses: string[] = [];
    const params: string[] = [];
    if (filter?.projectId !== undefined) { clauses.push("project_id = ?"); params.push(filter.projectId); }
    if (filter?.workGroupId !== undefined) { clauses.push("work_group_id = ?"); params.push(filter.workGroupId); }
    if (filter?.unresolvedOnly === true) clauses.push("resolved_at IS NULL");
    const where = clauses.length > 0 ? `WHERE ${clauses.join(" AND ")}` : "";
    return this.db
      .prepare(`SELECT payload_json, resolved_at FROM hub_alerts ${where} ORDER BY created_at ASC, alert_id ASC`)
      .all(...params)
      .map((raw) => mapHubAlertRow(HubAlertRowSchema.parse(raw)));
  }

  resolveHubAlert(alertId: HubAlertId, resolvedAtIso: string): boolean {
    const res = this.db
      .prepare("UPDATE hub_alerts SET resolved_at = ? WHERE alert_id = ? AND resolved_at IS NULL")
      .run(resolvedAtIso, alertId);
    return Number(res.changes) === 1;
  }
}
