import type { DatabaseSync } from "node:sqlite";
import {
  IdentitySchema,
  parseJson,
  type Identity,
} from "@orca-board/contract";
import { z } from "zod";
import {
  BoardEventRowSchema,
  CredentialRowSchema,
  DurableBoardEventSchema,
  SeqBoundsRowSchema,
  SqliteSequenceRowSchema,
  type DurableBoardEvent,
  type DurableBoardEventDraft,
  type EventRetentionBounds,
} from "./sqlite-types.ts";

function stripActivityForPersistence(
  draft: DurableBoardEventDraft,
): DurableBoardEventDraft {
  if (draft.kind === "agent_upserted") {
    return {
      ...draft,
      agent: {
        ...draft.agent,
        activity: null,
      },
    };
  }
  return draft;
}

export class SqliteAuthAndEventRepo {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  saveCredential(params: {
    readonly tokenHash: string;
    readonly identity: Identity;
    readonly createdAt: string;
    readonly expiresAt: string | null;
  }): void {
    this.db
      .prepare(
        "INSERT INTO credentials (token_hash, identity_kind, identity_json, created_at, expires_at, revoked_at) VALUES (?, ?, ?, ?, ?, NULL) ON CONFLICT(token_hash) DO NOTHING",
      )
      .run(
        params.tokenHash,
        params.identity.kind,
        JSON.stringify(params.identity),
        params.createdAt,
        params.expiresAt,
      );
  }

  findValidCredential(tokenHash: string, nowIso: string): Identity | null {
    const row = this.db
      .prepare(
        "SELECT identity_json FROM credentials WHERE token_hash = ? AND revoked_at IS NULL AND (expires_at IS NULL OR expires_at > ?)",
      )
      .get(tokenHash, nowIso);
    if (row === undefined) {
      return null;
    }
    return parseJson(CredentialRowSchema.parse(row).identity_json, IdentitySchema);
  }

  saveOneTimeCode(params: {
    readonly codeHash: string;
    readonly createdAt: string;
    readonly expiresAt: string;
  }): void {
    this.db
      .prepare(
        "INSERT INTO one_time_codes (code_hash, created_at, expires_at, consumed_at) VALUES (?, ?, ?, NULL)",
      )
      .run(params.codeHash, params.createdAt, params.expiresAt);
  }

  consumeOneTimeCode(codeHash: string, nowIso: string): boolean {
    const res = this.db
      .prepare(
        "UPDATE one_time_codes SET consumed_at = ? WHERE code_hash = ? AND consumed_at IS NULL AND expires_at > ?",
      )
      .run(nowIso, codeHash, nowIso);
    return Number(res.changes) === 1;
  }

  pruneExpiredOneTimeCodes(nowIso: string): number {
    const res = this.db
      .prepare(
        "DELETE FROM one_time_codes WHERE expires_at <= ? OR consumed_at IS NOT NULL",
      )
      .run(nowIso);
    return Number(res.changes);
  }

  appendBoardEvent(draft: DurableBoardEventDraft): DurableBoardEvent {
    const sanitized = stripActivityForPersistence(draft);
    const res = this.db
      .prepare(
        "INSERT INTO board_events (kind, server_time, payload_json) VALUES (?, ?, ?)",
      )
      .run(sanitized.kind, sanitized.serverTime, JSON.stringify(sanitized));
    const seq = Number(res.lastInsertRowid);
    return DurableBoardEventSchema.parse({ ...sanitized, seq });
  }

  getEventRetentionBounds(): EventRetentionBounds {
    const bounds = SeqBoundsRowSchema.parse(
      this.db
        .prepare("SELECT MIN(seq) AS oldest_seq, MAX(seq) AS max_seq FROM board_events")
        .get(),
    );
    const seqRow = this.db
      .prepare("SELECT seq FROM sqlite_sequence WHERE name = 'board_events'")
      .get();
    const sequenceMax =
      seqRow !== undefined ? SqliteSequenceRowSchema.parse(seqRow).seq : 0;
    return {
      oldestRetainedSeq: bounds.oldest_seq,
      latestSeq: Math.max(bounds.max_seq ?? 0, sequenceMax),
    };
  }

  listBoardEventsAfter(
    afterSeq: number,
    upToSeq?: number,
  ): readonly DurableBoardEvent[] {
    const rows =
      upToSeq !== undefined
        ? this.db
            .prepare(
              "SELECT seq, kind, payload_json FROM board_events WHERE seq > ? AND seq <= ? ORDER BY seq ASC",
            )
            .all(afterSeq, upToSeq)
        : this.db
            .prepare(
              "SELECT seq, kind, payload_json FROM board_events WHERE seq > ? ORDER BY seq ASC",
            )
            .all(afterSeq);
    return rows.map((raw) => {
      const row = BoardEventRowSchema.parse(raw);
      const body = parseJson(row.payload_json, z.record(z.string(), z.unknown()));
      return DurableBoardEventSchema.parse({ ...body, seq: row.seq });
    });
  }

  pruneBoardEvents(params: {
    readonly maxEvents: number;
    readonly minServerTimeIso: string;
  }): number {
    const byTime = Number(
      this.db
        .prepare("DELETE FROM board_events WHERE server_time < ?")
        .run(params.minServerTimeIso).changes,
    );
    const byCount = Number(
      this.db
        .prepare(
          "DELETE FROM board_events WHERE seq <= (SELECT seq FROM board_events ORDER BY seq DESC LIMIT 1 OFFSET ?)",
        )
        .run(params.maxEvents).changes,
    );
    const deleted = byTime + byCount;
    if (deleted > 0) {
      this.db.exec("PRAGMA incremental_vacuum(64)");
    }
    return deleted;
  }
}
