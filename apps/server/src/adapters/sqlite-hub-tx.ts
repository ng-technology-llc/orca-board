import type { DatabaseSync } from "node:sqlite";
import type { AgentId, WorkGroupId } from "@orca-board/contract";
import {
  AlarmRowSchema,
  EarliestDueRowSchema,
  InboxRowSchema,
  RoleSlotKeyRowSchema,
  mapAlarmRow,
  mapInboxRow,
} from "./sqlite-hub-mappers.ts";
import type {
  EnqueueHubInboxInput,
  HubInboxMessage,
  HubInboxStatus,
  StoredHubAlarm,
  UpdateAlarmStateCasInput,
  UpsertHubAlarmInput,
} from "./sqlite-hub-types.ts";

const INSERT_INBOX_SQL = `INSERT INTO hub_inbox_messages (
  message_id, lock_key, role_slot_key, project_id, work_group_id, issue_number,
  target_role, rule_id, trigger_event, prompt_template_key, payload_json,
  status, wake_id, target_agent_id, created_at, delivered_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL)`;

const UPSERT_ALARM_SQL = `INSERT INTO hub_alarms (
  alarm_key, layer, project_id, work_group_id, issue_number, role_slot_key,
  armed_at, due_at, duration_ms, state, generation,
  baseline_status_changed_ms, baseline_screen_digest, baseline_conversation_write_ms,
  probe_retry_count, next_probe_at, fired_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'armed', 1, ?, ?, ?, 0, NULL, NULL, ?)
ON CONFLICT(alarm_key) DO UPDATE SET
  layer = excluded.layer, project_id = excluded.project_id, work_group_id = excluded.work_group_id,
  issue_number = excluded.issue_number, role_slot_key = excluded.role_slot_key,
  armed_at = excluded.armed_at, due_at = excluded.due_at, duration_ms = excluded.duration_ms,
  state = 'armed', generation = hub_alarms.generation + 1,
  baseline_status_changed_ms = excluded.baseline_status_changed_ms,
  baseline_screen_digest = excluded.baseline_screen_digest,
  baseline_conversation_write_ms = excluded.baseline_conversation_write_ms,
  probe_retry_count = 0, next_probe_at = NULL, fired_at = NULL, updated_at = excluded.updated_at`;

export class SqliteHubTxRunner {
  private readonly db: DatabaseSync;
  private depth = 0;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  runSyncTx<T>(work: () => T): T {
    if (this.depth === 0) {
      this.db.exec("BEGIN IMMEDIATE");
      this.depth = 1;
      try {
        const result = work();
        this.db.exec("COMMIT");
        return result;
      } catch (err: unknown) {
        this.db.exec("ROLLBACK");
        throw err;
      } finally {
        this.depth = 0;
      }
    }
    const sp = `sp_hub_${String(this.depth)}`;
    this.depth += 1;
    this.db.exec(`SAVEPOINT ${sp}`);
    try {
      const result = work();
      this.db.exec(`RELEASE SAVEPOINT ${sp}`);
      return result;
    } catch (err: unknown) {
      this.db.exec(`ROLLBACK TO SAVEPOINT ${sp}`);
      this.db.exec(`RELEASE SAVEPOINT ${sp}`);
      throw err;
    } finally {
      this.depth -= 1;
    }
  }
}

export class SqliteHubInboxAlarmRepo {
  private readonly db: DatabaseSync;
  private readonly tx: SqliteHubTxRunner;

  constructor(db: DatabaseSync, tx: SqliteHubTxRunner) {
    this.db = db;
    this.tx = tx;
  }

  insertInboxMessage(input: EnqueueHubInboxInput): HubInboxMessage {
    this.db.prepare("DELETE FROM hub_inbox_messages WHERE lock_key = ? AND status = 'dropped'").run(input.lockKey);
    this.db.prepare(INSERT_INBOX_SQL).run(
      input.messageId, input.lockKey, input.roleSlotKey, input.projectId, input.workGroupId,
      input.issueNumber, input.targetRole, input.ruleId, input.triggerEvent,
      input.promptTemplateKey, JSON.stringify(input.payload), input.status, input.createdAt,
    );
    return mapInboxRow(InboxRowSchema.parse(this.db.prepare("SELECT * FROM hub_inbox_messages WHERE message_id = ?").get(input.messageId)));
  }

  listPendingInboxForSlot(roleSlotKey: string): readonly HubInboxMessage[] {
    return this.db
      .prepare("SELECT * FROM hub_inbox_messages WHERE role_slot_key = ? AND status = 'pending' ORDER BY created_at ASC, rowid ASC")
      .all(roleSlotKey)
      .map((raw) => mapInboxRow(InboxRowSchema.parse(raw)));
  }

  listInboxByStatus(status: HubInboxStatus): readonly HubInboxMessage[] {
    return this.db
      .prepare("SELECT * FROM hub_inbox_messages WHERE status = ? ORDER BY created_at ASC, rowid ASC")
      .all(status)
      .map((raw) => mapInboxRow(InboxRowSchema.parse(raw)));
  }

  listDispatchingInbox(): readonly HubInboxMessage[] {
    return this.db
      .prepare("SELECT * FROM hub_inbox_messages WHERE status IN ('dispatching', 'sent') ORDER BY created_at ASC, rowid ASC")
      .all()
      .map((raw) => mapInboxRow(InboxRowSchema.parse(raw)));
  }

  listRoleSlotsWithPendingInbox(): readonly string[] {
    return this.db
      .prepare("SELECT DISTINCT role_slot_key FROM hub_inbox_messages WHERE status = 'pending' ORDER BY role_slot_key ASC")
      .all()
      .map((raw) => RoleSlotKeyRowSchema.parse(raw).role_slot_key);
  }

  claimPendingInboxForWake(params: { readonly roleSlotKey: string; readonly messageIds: readonly string[]; readonly wakeId: string; readonly targetAgentId: AgentId; readonly nowIso: string }): number {
    if (params.messageIds.length === 0) return 0;
    return this.tx.runSyncTx(() => {
      const ph = params.messageIds.map(() => "?").join(", ");
      const res = this.db.prepare(`UPDATE hub_inbox_messages SET status = 'dispatching', wake_id = ?, target_agent_id = ? WHERE role_slot_key = ? AND status = 'pending' AND message_id IN (${ph})`).run(params.wakeId, params.targetAgentId, params.roleSlotKey, ...params.messageIds);
      const claimed = Number(res.changes);
      if (claimed > 0) {
        this.db.prepare("UPDATE hub_roles SET wake_count = wake_count + 1, expected_hub_turns = expected_hub_turns + 1, active_hub_turn = 1, updated_at = ? WHERE role_slot_key = ?").run(params.nowIso, params.roleSlotKey);
      }
      return claimed;
    });
  }

  markInboxSentByWakeId(wakeId: string): number {
    return Number(this.db.prepare("UPDATE hub_inbox_messages SET status = 'sent' WHERE wake_id = ? AND status = 'dispatching'").run(wakeId).changes);
  }

  markInboxDeliveredByWakeId(wakeId: string, deliveredAtIso: string): number {
    return Number(this.db.prepare("UPDATE hub_inbox_messages SET status = 'delivered', delivered_at = ? WHERE wake_id = ? AND status IN ('dispatching', 'sent')").run(deliveredAtIso, wakeId).changes);
  }

  rollbackDispatchingWake(params: { readonly roleSlotKey: string; readonly wakeId: string; readonly nowIso: string; readonly nextRetryAt: string | null; readonly includeSent?: boolean; readonly resetRetries?: boolean }): number {
    return this.tx.runSyncTx(() => {
      const statusClause = params.includeSent === true ? "status IN ('dispatching', 'sent')" : "status = 'dispatching'";
      const reverted = Number(this.db.prepare(`UPDATE hub_inbox_messages SET status = 'pending', wake_id = NULL, target_agent_id = NULL WHERE role_slot_key = ? AND wake_id = ? AND ${statusClause}`).run(params.roleSlotKey, params.wakeId).changes);
      if (reverted > 0) {
        const retrySql = params.resetRetries === true ? "action_retry_count = 0, next_action_retry_at = NULL" : "action_retry_count = action_retry_count + 1, next_action_retry_at = ?";
        const args = params.resetRetries === true ? [params.nowIso, params.roleSlotKey] : [params.nextRetryAt, params.nowIso, params.roleSlotKey];
        this.db.prepare(`UPDATE hub_roles SET wake_count = MAX(0, wake_count - 1), expected_hub_turns = MAX(0, expected_hub_turns - 1), active_hub_turn = CASE WHEN expected_hub_turns <= 1 THEN 0 ELSE active_hub_turn END, ${retrySql}, updated_at = ? WHERE role_slot_key = ?`).run(...args);
      }
      return reverted;
    });
  }

  parkPendingInboxForSlot(roleSlotKey: string): number {
    const res = this.db
      .prepare("UPDATE hub_inbox_messages SET status = 'parked' WHERE role_slot_key = ? AND status = 'pending'")
      .run(roleSlotKey);
    return Number(res.changes);
  }

  unparkInboxForSlot(roleSlotKey: string): number {
    const res = this.db
      .prepare("UPDATE hub_inbox_messages SET status = 'pending' WHERE role_slot_key = ? AND status = 'parked'")
      .run(roleSlotKey);
    return Number(res.changes);
  }

  discardInboxForSlot(params: { readonly roleSlotKey: string; readonly releaseWakeLocks: boolean }): number {
    return this.tx.runSyncTx(() => {
      if (params.releaseWakeLocks) {
        this.db
          .prepare("DELETE FROM hub_wake_locks WHERE lock_key IN (SELECT lock_key FROM hub_inbox_messages WHERE role_slot_key = ? AND status IN ('pending', 'parked', 'sent'))")
          .run(params.roleSlotKey);
        const res = this.db
          .prepare("DELETE FROM hub_inbox_messages WHERE role_slot_key = ? AND status IN ('pending', 'parked', 'sent')")
          .run(params.roleSlotKey);
        return Number(res.changes);
      }
      const res = this.db
        .prepare("UPDATE hub_inbox_messages SET status = 'dropped', wake_id = NULL, target_agent_id = NULL WHERE role_slot_key = ? AND status IN ('pending', 'parked', 'sent')")
        .run(params.roleSlotKey);
      return Number(res.changes);
    });
  }

  getAlarm(alarmKey: string): StoredHubAlarm | null {
    const row = this.db.prepare("SELECT * FROM hub_alarms WHERE alarm_key = ?").get(alarmKey);
    return row === undefined ? null : mapAlarmRow(AlarmRowSchema.parse(row));
  }

  listAllAlarms(): readonly StoredHubAlarm[] {
    return this.db.prepare("SELECT * FROM hub_alarms ORDER BY alarm_key ASC").all().map((raw) => mapAlarmRow(AlarmRowSchema.parse(raw)));
  }

  listArmedAlarms(): readonly StoredHubAlarm[] {
    return this.db
      .prepare("SELECT * FROM hub_alarms WHERE state = 'armed' ORDER BY COALESCE(next_probe_at, due_at) ASC, alarm_key ASC")
      .all()
      .map((raw) => mapAlarmRow(AlarmRowSchema.parse(raw)));
  }

  listAlarmsForSlot(roleSlotKey: string): readonly StoredHubAlarm[] {
    return this.db
      .prepare("SELECT * FROM hub_alarms WHERE role_slot_key = ? ORDER BY due_at ASC, alarm_key ASC")
      .all(roleSlotKey)
      .map((raw) => mapAlarmRow(AlarmRowSchema.parse(raw)));
  }

  getEarliestWakeupDueIso(): string | null {
    const row = this.db
      .prepare(`SELECT MIN(due_at) AS due_at FROM (
        SELECT COALESCE(next_probe_at, due_at) AS due_at FROM hub_alarms WHERE state = 'armed'
        UNION ALL
        SELECT next_action_retry_at AS due_at FROM hub_roles WHERE next_action_retry_at IS NOT NULL
      )`)
      .get();
    return row === undefined ? null : EarliestDueRowSchema.parse(row).due_at;
  }

  upsertArmedAlarm(input: UpsertHubAlarmInput): StoredHubAlarm {
    this.db.prepare(UPSERT_ALARM_SQL).run(
      input.alarmKey, input.layer, input.projectId, input.workGroupId, input.issueNumber, input.roleSlotKey,
      input.armedAt, input.dueAt, input.durationMs,
      input.baselineStatusChangedMs, input.baselineScreenDigest, input.baselineConversationWriteMs,
      input.updatedAt,
    );
    return mapAlarmRow(AlarmRowSchema.parse(this.db.prepare("SELECT * FROM hub_alarms WHERE alarm_key = ?").get(input.alarmKey)));
  }

  updateAlarmStateCas(params: UpdateAlarmStateCasInput): StoredHubAlarm | null {
    const current = this.getAlarm(params.alarmKey);
    if (current === null || current.generation !== params.expectedGeneration) return null;
    const res = this.db
      .prepare(`UPDATE hub_alarms SET
        state = ?, generation = generation + 1, due_at = ?,
        baseline_status_changed_ms = ?, baseline_screen_digest = ?, baseline_conversation_write_ms = ?,
        probe_retry_count = 0, next_probe_at = NULL, fired_at = ?, updated_at = ?
        WHERE alarm_key = ? AND generation = ?`)
      .run(
        params.nextState,
        params.dueAt ?? current.dueAt,
        params.baselineStatusChangedMs !== undefined ? params.baselineStatusChangedMs : current.baselineStatusChangedMs,
        params.baselineScreenDigest !== undefined ? params.baselineScreenDigest : current.baselineScreenDigest,
        params.baselineConversationWriteMs !== undefined ? params.baselineConversationWriteMs : current.baselineConversationWriteMs,
        params.firedAt !== undefined ? params.firedAt : current.firedAt,
        params.nowIso,
        params.alarmKey,
        params.expectedGeneration,
      );
    if (Number(res.changes) !== 1) return null;
    return this.getAlarm(params.alarmKey);
  }

  recordAlarmProbeRetry(alarmKey: string, expectedGeneration: number, retryCount: number, nextProbeAt: string | null, nowIso: string): boolean {
    const res = this.db
      .prepare("UPDATE hub_alarms SET probe_retry_count = ?, next_probe_at = ?, updated_at = ? WHERE alarm_key = ? AND state = 'armed' AND generation = ?")
      .run(retryCount, nextProbeAt, nowIso, alarmKey, expectedGeneration);
    return Number(res.changes) === 1;
  }

  cancelAlarm(alarmKey: string, nowIso: string): boolean {
    const res = this.db
      .prepare("UPDATE hub_alarms SET state = 'cancelled', generation = generation + 1, next_probe_at = NULL, updated_at = ? WHERE alarm_key = ? AND state != 'cancelled'")
      .run(nowIso, alarmKey);
    return Number(res.changes) === 1;
  }

  cancelAlarmsForSlot(roleSlotKey: string, nowIso: string): number {
    const res = this.db
      .prepare("UPDATE hub_alarms SET state = 'cancelled', generation = generation + 1, next_probe_at = NULL, updated_at = ? WHERE role_slot_key = ? AND state != 'cancelled'")
      .run(nowIso, roleSlotKey);
    return Number(res.changes);
  }

  pauseArmedAlarmsForSlot(roleSlotKey: string, nowIso: string): number {
    const res = this.db
      .prepare("UPDATE hub_alarms SET state = 'paused_waiting', generation = generation + 1, next_probe_at = NULL, updated_at = ? WHERE role_slot_key = ? AND state = 'armed'")
      .run(nowIso, roleSlotKey);
    return Number(res.changes);
  }

  resumePausedAlarmsForWorkGroup(workGroupId: WorkGroupId, issueNumber: number | null, nowIso: string): number {
    const rows = issueNumber !== null
      ? this.db.prepare("SELECT * FROM hub_alarms WHERE work_group_id = ? AND (issue_number = ? OR issue_number IS NULL) AND state = 'paused_waiting'").all(workGroupId, issueNumber)
      : this.db.prepare("SELECT * FROM hub_alarms WHERE work_group_id = ? AND state = 'paused_waiting'").all(workGroupId);
    const nowMs = Date.parse(nowIso);
    let resumed = 0;
    for (const raw of rows) {
      const alarm = mapAlarmRow(AlarmRowSchema.parse(raw));
      const dueAt = new Date(nowMs + alarm.durationMs).toISOString();
      const res = this.db
        .prepare("UPDATE hub_alarms SET state = 'armed', generation = generation + 1, armed_at = ?, due_at = ?, probe_retry_count = 0, next_probe_at = NULL, updated_at = ? WHERE alarm_key = ? AND state = 'paused_waiting'")
        .run(nowIso, dueAt, nowIso, alarm.alarmKey);
      resumed += Number(res.changes);
    }
    return resumed;
  }
}
