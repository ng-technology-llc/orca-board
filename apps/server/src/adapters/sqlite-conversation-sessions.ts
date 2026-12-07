import type { DatabaseSync } from "node:sqlite";
import type { AgentId, ConversationSessionId } from "@orca-board/contract";
import { z } from "zod";
import {
  ConversationSessionRowSchema,
  mapConversationSessionRow,
  type StoredConversationSession,
  type UpsertConversationSessionInput,
} from "./sqlite-types.ts";

const MaxOrderRowSchema = z.object({
  max_order: z.number().int().min(1).nullable(),
});

export class SqliteConversationSessionRepo {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  list(agentId: AgentId): readonly StoredConversationSession[] {
    return this.db
      .prepare(
        "SELECT * FROM conversation_sessions WHERE agent_id = ? ORDER BY session_order ASC",
      )
      .all(agentId)
      .map((raw) =>
        mapConversationSessionRow(ConversationSessionRowSchema.parse(raw)),
      );
  }

  get(
    agentId: AgentId,
    sessionId: ConversationSessionId,
  ): StoredConversationSession | null {
    const row = this.db
      .prepare(
        "SELECT * FROM conversation_sessions WHERE agent_id = ? AND session_id = ?",
      )
      .get(agentId, sessionId);
    if (row === undefined) {
      return null;
    }
    return mapConversationSessionRow(ConversationSessionRowSchema.parse(row));
  }

  private insertNew(input: UpsertConversationSessionInput): void {
    const maxRow = MaxOrderRowSchema.parse(
      this.db
        .prepare(
          "SELECT MAX(session_order) AS max_order FROM conversation_sessions WHERE agent_id = ?",
        )
        .get(input.agentId),
    );
    const nextOrder = (maxRow.max_order ?? 0) + 1;
    this.db
      .prepare(`
        INSERT INTO conversation_sessions (
          agent_id, session_id, session_order, provider,
          file_path, full_file_path, started_at, last_activity_at, title, is_current
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        input.agentId,
        input.sessionId,
        nextOrder,
        input.provider,
        input.filePath ?? null,
        input.fullFilePath ?? null,
        input.nowIso,
        input.nowIso,
        input.title ?? null,
        input.markCurrent ? 1 : 0,
      );
  }

  private updateExisting(
    existing: StoredConversationSession,
    input: UpsertConversationSessionInput,
  ): void {
    const nextLastActivity =
      input.nowIso >= existing.lastActivityAt
        ? input.nowIso
        : existing.lastActivityAt;
    this.db
      .prepare(`
        UPDATE conversation_sessions SET
          provider = ?, file_path = ?, full_file_path = ?,
          last_activity_at = ?, title = ?, is_current = ?
        WHERE agent_id = ? AND session_id = ?
      `)
      .run(
        input.provider,
        input.filePath !== undefined ? input.filePath : existing.filePath,
        input.fullFilePath !== undefined
          ? input.fullFilePath
          : existing.fullFilePath,
        nextLastActivity,
        input.title !== undefined ? input.title : existing.title,
        input.markCurrent || existing.isCurrent ? 1 : 0,
        input.agentId,
        input.sessionId,
      );
  }

  upsert(input: UpsertConversationSessionInput): StoredConversationSession {
    const existing = this.get(input.agentId, input.sessionId);
    this.db.exec("BEGIN IMMEDIATE");
    try {
      if (input.markCurrent) {
        this.db
          .prepare(
            "UPDATE conversation_sessions SET is_current = 0 WHERE agent_id = ?",
          )
          .run(input.agentId);
      }
      if (existing === null) {
        this.insertNew(input);
      } else {
        this.updateExisting(existing, input);
      }
      this.db.exec("COMMIT");
    } catch (err: unknown) {
      this.db.exec("ROLLBACK");
      throw err;
    }
    const saved = this.get(input.agentId, input.sessionId);
    if (saved === null) {
      throw new Error("Failed to read upserted conversation session");
    }
    return saved;
  }

  deleteForAgent(agentId: AgentId): void {
    this.db
      .prepare("DELETE FROM conversation_sessions WHERE agent_id = ?")
      .run(agentId);
  }
}
