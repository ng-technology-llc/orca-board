import type { DatabaseSync } from "node:sqlite";
import { validateHubEventPayload, type AgentId } from "@orca-board/contract";
import {
  HubEventRowSchema,
  KnownFactRowSchema,
  QueueKeyRowSchema,
  ReconcileMetaRowSchema,
  TerminalWatermarkRowSchema,
  mapHubEventRow,
  mapKnownFactRow,
  mapReconcileMetaRow,
  mapWatermarkRow,
} from "./sqlite-hub-mappers.ts";
import type {
  AppendHubEventInput,
  HubEventStatus,
  StoredHubEvent,
  StoredKnownFact,
  StoredReconcileMeta,
  StoredTerminalWatermark,
  UpsertTerminalWatermarkInput,
} from "./sqlite-hub-types.ts";

const INSERT_EVENT_SQL = `INSERT OR IGNORE INTO hub_events (
  event_id, source_key, queue_key, layer, trigger_event, project_id,
  work_group_id, issue_number, subject_key, payload_json, status, error_code, created_at, processed_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', NULL, ?, NULL)`;

const UPSERT_WATERMARK_LIVE_SQL = `INSERT INTO hub_terminal_watermarks (
  agent_id, terminal_id, status, busy, alive, last_seq, last_turn,
  status_changed_at_ms, processed_seq, processed_turn, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, -1, 0, ?)
ON CONFLICT(agent_id) DO UPDATE SET
  terminal_id = COALESCE(excluded.terminal_id, hub_terminal_watermarks.terminal_id),
  status = CASE WHEN excluded.last_seq > hub_terminal_watermarks.last_seq THEN excluded.status ELSE hub_terminal_watermarks.status END,
  busy = CASE WHEN excluded.last_seq > hub_terminal_watermarks.last_seq THEN excluded.busy ELSE hub_terminal_watermarks.busy END,
  alive = CASE WHEN excluded.last_seq > hub_terminal_watermarks.last_seq THEN excluded.alive ELSE hub_terminal_watermarks.alive END,
  last_turn = MAX(hub_terminal_watermarks.last_turn, excluded.last_turn),
  status_changed_at_ms = CASE WHEN excluded.last_seq > hub_terminal_watermarks.last_seq THEN COALESCE(excluded.status_changed_at_ms, hub_terminal_watermarks.status_changed_at_ms) ELSE hub_terminal_watermarks.status_changed_at_ms END,
  last_seq = MAX(hub_terminal_watermarks.last_seq, excluded.last_seq),
  updated_at = excluded.updated_at`;

const UPSERT_WATERMARK_SNAP_SQL = `INSERT INTO hub_terminal_watermarks (
  agent_id, terminal_id, status, busy, alive, last_seq, last_turn,
  status_changed_at_ms, processed_seq, processed_turn, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(agent_id) DO UPDATE SET
  terminal_id = COALESCE(excluded.terminal_id, hub_terminal_watermarks.terminal_id),
  status = CASE WHEN hub_terminal_watermarks.last_seq <= excluded.last_seq THEN excluded.status ELSE hub_terminal_watermarks.status END,
  busy = CASE WHEN hub_terminal_watermarks.last_seq <= excluded.last_seq THEN excluded.busy ELSE hub_terminal_watermarks.busy END,
  alive = CASE WHEN hub_terminal_watermarks.last_seq <= excluded.last_seq THEN excluded.alive ELSE hub_terminal_watermarks.alive END,
  last_turn = MAX(hub_terminal_watermarks.last_turn, excluded.last_turn),
  status_changed_at_ms = CASE WHEN hub_terminal_watermarks.last_seq <= excluded.last_seq THEN excluded.status_changed_at_ms ELSE hub_terminal_watermarks.status_changed_at_ms END,
  last_seq = MAX(hub_terminal_watermarks.last_seq, excluded.last_seq),
  processed_seq = MAX(hub_terminal_watermarks.processed_seq, excluded.processed_seq),
  processed_turn = MAX(hub_terminal_watermarks.processed_turn, excluded.processed_turn),
  updated_at = excluded.updated_at`;

const UPSERT_FACT_SQL = `INSERT INTO hub_known_facts (
  scope_key, fact_category, commit_sha, fact_event, subject_key, project_id, work_group_id, issue_number, payload_json, observed_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(scope_key, fact_category, commit_sha) DO UPDATE SET
  fact_event = excluded.fact_event, subject_key = excluded.subject_key,
  payload_json = excluded.payload_json, observed_at = excluded.observed_at`;

export class SqliteHubEventsRepo {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  appendEvent(input: AppendHubEventInput): { readonly inserted: boolean; readonly event: StoredHubEvent | null } {
    const validated = validateHubEventPayload(input.triggerEvent, input.payload);
    if (!validated.ok) return { inserted: false, event: null };
    const res = this.db.prepare(INSERT_EVENT_SQL).run(
      input.eventId, input.sourceKey, input.queueKey, input.layer, input.triggerEvent,
      input.projectId, input.workGroupId, input.issueNumber, input.subjectKey,
      JSON.stringify(validated.payload), input.createdAt,
    );
    const inserted = Number(res.changes) === 1;
    const row = this.db.prepare("SELECT * FROM hub_events WHERE event_id = ?").get(input.eventId);
    return { inserted, event: row === undefined ? null : mapHubEventRow(HubEventRowSchema.parse(row)) };
  }

  listPendingQueueKeys(): readonly string[] {
    return this.db
      .prepare("SELECT DISTINCT queue_key FROM hub_events WHERE status = 'pending' ORDER BY queue_key ASC")
      .all()
      .map((raw) => QueueKeyRowSchema.parse(raw).queue_key);
  }

  peekNextPendingEventForQueue(queueKey: string): StoredHubEvent | null {
    const row = this.db
      .prepare("SELECT * FROM hub_events WHERE queue_key = ? AND status = 'pending' ORDER BY event_seq ASC LIMIT 1")
      .get(queueKey);
    return row === undefined ? null : mapHubEventRow(HubEventRowSchema.parse(row));
  }

  peekNextPendingControlEventForQueue(queueKey: string): StoredHubEvent | null {
    const row = this.db
      .prepare("SELECT * FROM hub_events WHERE queue_key = ? AND status = 'pending' AND trigger_event IN ('owner_breaker_reset', 'work_group_disbanded', 'action_failed', 'managed_role_lost') ORDER BY event_seq ASC LIMIT 1")
      .get(queueKey);
    return row === undefined ? null : mapHubEventRow(HubEventRowSchema.parse(row));
  }

  listEventsByStatus(status: HubEventStatus): readonly StoredHubEvent[] {
    return this.db
      .prepare("SELECT * FROM hub_events WHERE status = ? ORDER BY event_seq ASC")
      .all(status)
      .map((raw) => mapHubEventRow(HubEventRowSchema.parse(raw)));
  }

  markEventProcessed(eventSeq: number, processedAtIso: string): void {
    this.db
      .prepare("UPDATE hub_events SET status = 'processed', processed_at = ? WHERE event_seq = ?")
      .run(processedAtIso, eventSeq);
  }

  markEventHalted(eventSeq: number, errorCode: string, processedAtIso: string): void {
    this.db
      .prepare("UPDATE hub_events SET status = 'halted', error_code = ?, processed_at = ? WHERE event_seq = ?")
      .run(errorCode, processedAtIso, eventSeq);
  }

  archiveProcessedEventsForQueue(queueKey: string): number {
    const res = this.db
      .prepare("DELETE FROM hub_events WHERE queue_key = ? AND status IN ('processed', 'archived')")
      .run(queueKey);
    return Number(res.changes);
  }

  upsertTerminalWatermark(input: UpsertTerminalWatermarkInput, forceFromSnapshot = false): StoredTerminalWatermark {
    if (forceFromSnapshot) {
      this.db.prepare(UPSERT_WATERMARK_SNAP_SQL).run(
        input.agentId, input.terminalId, input.status, input.busy ? 1 : 0, input.alive ? 1 : 0,
        input.lastSeq, input.lastTurn, input.statusChangedAtMs, input.lastSeq, input.lastTurn, input.updatedAt,
      );
    } else {
      this.db.prepare(UPSERT_WATERMARK_LIVE_SQL).run(
        input.agentId, input.terminalId, input.status, input.busy ? 1 : 0, input.alive ? 1 : 0,
        input.lastSeq, input.lastTurn, input.statusChangedAtMs, input.updatedAt,
      );
    }
    return mapWatermarkRow(
      TerminalWatermarkRowSchema.parse(this.db.prepare("SELECT * FROM hub_terminal_watermarks WHERE agent_id = ?").get(input.agentId)),
    );
  }

  getTerminalWatermark(agentId: AgentId): StoredTerminalWatermark | null {
    const row = this.db.prepare("SELECT * FROM hub_terminal_watermarks WHERE agent_id = ?").get(agentId);
    return row === undefined ? null : mapWatermarkRow(TerminalWatermarkRowSchema.parse(row));
  }

  listUnprocessedWatermarks(): readonly StoredTerminalWatermark[] {
    return this.db
      .prepare("SELECT * FROM hub_terminal_watermarks WHERE last_seq > processed_seq OR last_turn > processed_turn ORDER BY last_seq ASC, agent_id ASC")
      .all()
      .map((raw) => mapWatermarkRow(TerminalWatermarkRowSchema.parse(raw)));
  }

  markWatermarkProcessed(agentId: AgentId, processedSeq: number, processedTurn: number): void {
    this.db
      .prepare("UPDATE hub_terminal_watermarks SET processed_seq = MAX(processed_seq, ?), processed_turn = MAX(processed_turn, ?) WHERE agent_id = ?")
      .run(processedSeq, processedTurn, agentId);
  }

  skipWatermarksUpToSeq(snapshotSeq: number): number {
    const res = this.db
      .prepare("UPDATE hub_terminal_watermarks SET processed_seq = MAX(processed_seq, ?) WHERE last_seq <= ? AND processed_seq < ?")
      .run(snapshotSeq, snapshotSeq, snapshotSeq);
    return Number(res.changes);
  }

  deleteTerminalWatermarks(agentIds: readonly AgentId[]): number {
    if (agentIds.length === 0) return 0;
    const ph = agentIds.map(() => "?").join(", ");
    const res = this.db.prepare(`DELETE FROM hub_terminal_watermarks WHERE agent_id IN (${ph})`).run(...agentIds);
    return Number(res.changes);
  }

  upsertKnownFact(fact: StoredKnownFact): void {
    this.db.prepare(UPSERT_FACT_SQL).run(
      fact.scopeKey, fact.factCategory, fact.commitSha, fact.factEvent, fact.subjectKey, fact.projectId,
      fact.workGroupId, fact.issueNumber, JSON.stringify(fact.payload), fact.observedAt,
    );
  }

  listKnownFactsByScope(scopeKey: string): readonly StoredKnownFact[] {
    return this.db
      .prepare("SELECT * FROM hub_known_facts WHERE scope_key = ? ORDER BY observed_at ASC, fact_category ASC, commit_sha ASC")
      .all(scopeKey)
      .map((raw) => mapKnownFactRow(KnownFactRowSchema.parse(raw)));
  }

  getReconcileMeta(): StoredReconcileMeta {
    const row = this.db.prepare("SELECT desired_round, completed_round, last_snapshot_seq, updated_at FROM hub_reconcile_meta WHERE id = 1").get();
    if (row === undefined) {
      return { desiredRound: 0, completedRound: 0, lastSnapshotSeq: -1, updatedAt: "1970-01-01T00:00:00.000Z" };
    }
    return mapReconcileMetaRow(ReconcileMetaRowSchema.parse(row));
  }

  bumpDesiredReconcileRound(nowIso: string): StoredReconcileMeta {
    this.db
      .prepare(`INSERT INTO hub_reconcile_meta (id, desired_round, completed_round, last_snapshot_seq, updated_at)
        VALUES (1, 1, 0, -1, ?)
        ON CONFLICT(id) DO UPDATE SET desired_round = hub_reconcile_meta.desired_round + 1, updated_at = excluded.updated_at`)
      .run(nowIso);
    return this.getReconcileMeta();
  }

  completeReconcileRound(round: number, snapshotSeq: number, nowIso: string): StoredReconcileMeta {
    this.db
      .prepare(`INSERT INTO hub_reconcile_meta (id, desired_round, completed_round, last_snapshot_seq, updated_at)
        VALUES (1, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          completed_round = MAX(hub_reconcile_meta.completed_round, excluded.completed_round),
          last_snapshot_seq = MAX(hub_reconcile_meta.last_snapshot_seq, excluded.last_snapshot_seq),
          updated_at = excluded.updated_at`)
      .run(round, round, snapshotSeq, nowIso);
    return this.getReconcileMeta();
  }
}
