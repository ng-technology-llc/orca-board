import type { DatabaseSync } from "node:sqlite";
import type { WorkGroupId } from "@orca-board/contract";
import {
  AlarmRowSchema,
  EarliestDueRowSchema,
  mapAlarmRow,
} from "./sqlite-hub-mappers.ts";
import type {
  StoredHubAlarm,
  UpdateAlarmStateCasInput,
  UpsertHubAlarmInput,
} from "./sqlite-hub-types.ts";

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

export class SqliteHubAlarmsRepo {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  getAlarm(alarmKey: string): StoredHubAlarm | null {
    const row = this.db.prepare("SELECT * FROM hub_alarms WHERE alarm_key = ?").get(alarmKey);
    return row === undefined ? null : mapAlarmRow(AlarmRowSchema.parse(row));
  }

  listAllAlarms(): readonly StoredHubAlarm[] {
    return this.db
      .prepare("SELECT * FROM hub_alarms ORDER BY alarm_key ASC")
      .all()
      .map((raw) => mapAlarmRow(AlarmRowSchema.parse(raw)));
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

  recordAlarmProbeRetry(
    alarmKey: string,
    expectedGeneration: number,
    retryCount: number,
    nextProbeAt: string | null,
    nowIso: string,
  ): boolean {
    const res = this.db
      .prepare("UPDATE hub_alarms SET probe_retry_count = ?, next_probe_at = ?, updated_at = ? WHERE alarm_key = ? AND state = 'armed' AND generation = ?")
      .run(retryCount, nextProbeAt, nowIso, alarmKey, expectedGeneration);
    return Number(res.changes) === 1;
  }

  resetArmedAlarmProbeRetries(nowIso: string): number {
    const res = this.db
      .prepare("UPDATE hub_alarms SET probe_retry_count = 0, next_probe_at = NULL, updated_at = ? WHERE state = 'armed' AND (probe_retry_count > 0 OR next_probe_at IS NOT NULL)")
      .run(nowIso);
    return Number(res.changes);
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
