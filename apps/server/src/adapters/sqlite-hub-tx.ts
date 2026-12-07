import type { DatabaseSync } from "node:sqlite";
import type { AgentId, WorkGroupId } from "@orca-board/contract";
import {
  InboxRowSchema,
  RoleSlotKeyRowSchema,
  mapInboxRow,
} from "./sqlite-hub-mappers.ts";
import type {
  EnqueueHubInboxInput,
  HubInboxMessage,
  HubInboxStatus,
} from "./sqlite-hub-types.ts";

const INSERT_INBOX_SQL = `INSERT INTO hub_inbox_messages (
  message_id, lock_key, role_slot_key, project_id, work_group_id, issue_number,
  target_role, rule_id, trigger_event, prompt_template_key, payload_json,
  status, entity_state_epoch, wake_id, target_agent_id, created_at, delivered_at, drop_reason, dropped_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, NULL, NULL, NULL)`;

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

export class SqliteHubInboxRepo {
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
      input.promptTemplateKey, JSON.stringify(input.payload), input.status, input.entityStateEpoch ?? 1, input.createdAt,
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

  claimPendingInboxForWake(params: {
    readonly roleSlotKey: string;
    readonly messageIds: readonly string[];
    readonly wakeId: string;
    readonly targetAgentId: AgentId;
    readonly nowIso: string;
  }): number {
    if (params.messageIds.length === 0) return 0;
    return this.tx.runSyncTx(() => {
      const ph = params.messageIds.map(() => "?").join(", ");
      const res = this.db
        .prepare(`UPDATE hub_inbox_messages SET status = 'dispatching', wake_id = ?, target_agent_id = ? WHERE role_slot_key = ? AND status = 'pending' AND message_id IN (${ph})`)
        .run(params.wakeId, params.targetAgentId, params.roleSlotKey, ...params.messageIds);
      const claimed = Number(res.changes);
      if (claimed > 0) {
        this.db
          .prepare("UPDATE hub_roles SET wake_count = wake_count + 1, expected_hub_turns = expected_hub_turns + 1, active_hub_turn = 1, updated_at = ? WHERE role_slot_key = ?")
          .run(params.nowIso, params.roleSlotKey);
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

  rollbackDispatchingWake(params: {
    readonly roleSlotKey: string;
    readonly wakeId: string;
    readonly nowIso: string;
    readonly nextRetryAt: string | null;
    readonly includeSent?: boolean;
    readonly resetRetries?: boolean;
    readonly targetStatus?: "pending" | "parked";
  }): number {
    return this.tx.runSyncTx(() => {
      const nextStatus = params.targetStatus ?? "pending";
      const statusClause = params.includeSent === true ? "status IN ('dispatching', 'sent')" : "status = 'dispatching'";
      const reverted = Number(
        this.db
          .prepare(`UPDATE hub_inbox_messages SET status = ?, wake_id = NULL, target_agent_id = NULL WHERE role_slot_key = ? AND wake_id = ? AND ${statusClause}`)
          .run(nextStatus, params.roleSlotKey, params.wakeId).changes,
      );
      if (reverted > 0) {
        const retrySql = params.resetRetries === true
          ? "action_retry_count = 0, next_action_retry_at = NULL"
          : "action_retry_count = action_retry_count + 1, next_action_retry_at = ?";
        const args = params.resetRetries === true ? [params.nowIso, params.roleSlotKey] : [params.nextRetryAt, params.nowIso, params.roleSlotKey];
        this.db
          .prepare(`UPDATE hub_roles SET wake_count = MAX(0, wake_count - 1), expected_hub_turns = MAX(0, expected_hub_turns - 1), active_hub_turn = CASE WHEN expected_hub_turns <= 1 THEN 0 ELSE active_hub_turn END, ${retrySql}, updated_at = ? WHERE role_slot_key = ?`)
          .run(...args);
      }
      return reverted;
    });
  }

  parkPendingInboxForSlot(roleSlotKey: string): number {
    return Number(this.db.prepare("UPDATE hub_inbox_messages SET status = 'parked' WHERE role_slot_key = ? AND status = 'pending'").run(roleSlotKey).changes);
  }

  parkPendingInboxMessages(messageIds: readonly string[]): number {
    if (messageIds.length === 0) return 0;
    const ph = messageIds.map(() => "?").join(", ");
    return Number(this.db.prepare(`UPDATE hub_inbox_messages SET status = 'parked' WHERE status = 'pending' AND message_id IN (${ph})`).run(...messageIds).changes);
  }

  parkPendingInboxForWorkGroup(workGroupId: WorkGroupId): number {
    return Number(this.db.prepare("UPDATE hub_inbox_messages SET status = 'parked' WHERE work_group_id = ? AND status = 'pending'").run(workGroupId).changes);
  }

  unparkInboxForSlot(roleSlotKey: string): number {
    return Number(this.db.prepare("UPDATE hub_inbox_messages SET status = 'pending' WHERE role_slot_key = ? AND status = 'parked'").run(roleSlotKey).changes);
  }

  unparkInboxForWorkGroup(workGroupId: WorkGroupId): number {
    return Number(this.db.prepare("UPDATE hub_inbox_messages SET status = 'pending' WHERE work_group_id = ? AND status = 'parked'").run(workGroupId).changes);
  }

  dropInboxMessages(params: {
    readonly messageIds: readonly string[];
    readonly dropReason: string;
    readonly droppedAtIso: string;
  }): number {
    if (params.messageIds.length === 0) return 0;
    const ph = params.messageIds.map(() => "?").join(", ");
    return Number(
      this.db
        .prepare(`UPDATE hub_inbox_messages SET status = 'dropped', wake_id = NULL, target_agent_id = NULL, drop_reason = ?, dropped_at = ? WHERE status IN ('pending', 'parked') AND message_id IN (${ph})`)
        .run(params.dropReason, params.droppedAtIso, ...params.messageIds).changes,
    );
  }

  dropInboxForWorkGroup(params: {
    readonly workGroupId: WorkGroupId;
    readonly dropReason: string;
    readonly droppedAtIso: string;
  }): readonly HubInboxMessage[] {
    return this.tx.runSyncTx(() => {
      const targets = this.db
        .prepare("SELECT * FROM hub_inbox_messages WHERE work_group_id = ? AND status IN ('pending', 'parked') ORDER BY created_at ASC, rowid ASC")
        .all(params.workGroupId)
        .map((raw) => mapInboxRow(InboxRowSchema.parse(raw)));
      if (targets.length === 0) return [];
      this.db
        .prepare("UPDATE hub_inbox_messages SET status = 'dropped', wake_id = NULL, target_agent_id = NULL, drop_reason = ?, dropped_at = ? WHERE work_group_id = ? AND status IN ('pending', 'parked')")
        .run(params.dropReason, params.droppedAtIso, params.workGroupId);
      return targets.map((m) => ({
        ...m,
        status: "dropped" as const,
        wakeId: null,
        targetAgentId: null,
        dropReason: params.dropReason,
        droppedAt: params.droppedAtIso,
      }));
    });
  }

  discardInboxForSlot(params: {
    readonly roleSlotKey: string;
    readonly releaseWakeLocks: boolean;
    readonly droppedAtIso?: string;
  }): number {
    return this.tx.runSyncTx(() => {
      if (params.releaseWakeLocks) {
        this.db
          .prepare("DELETE FROM hub_wake_locks WHERE lock_key IN (SELECT lock_key FROM hub_inbox_messages WHERE role_slot_key = ? AND status IN ('pending', 'parked', 'sent'))")
          .run(params.roleSlotKey);
        return Number(
          this.db
            .prepare("DELETE FROM hub_inbox_messages WHERE role_slot_key = ? AND status IN ('pending', 'parked', 'sent')")
            .run(params.roleSlotKey).changes,
        );
      }
      const droppedAt = params.droppedAtIso ?? new Date().toISOString();
      return Number(
        this.db
          .prepare("UPDATE hub_inbox_messages SET status = 'dropped', wake_id = NULL, target_agent_id = NULL, drop_reason = 'manual_discard', dropped_at = ? WHERE role_slot_key = ? AND status IN ('pending', 'parked', 'sent')")
          .run(droppedAt, params.roleSlotKey).changes,
      );
    });
  }
}
