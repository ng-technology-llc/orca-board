import { chmodSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
<<<<<<< HEAD
import {
  MIGRATION_V4_HUB_SQL,
  MIGRATION_V5_HUB_INBOX_DROP_AUDIT_SQL,
} from "./sqlite-hub-schema.ts";
=======
import { MIGRATION_V4_HUB_SQL } from "./sqlite-hub-schema.ts";
import { MIGRATION_V5_FRONT_GATE_SQL } from "./front-gate/sqlite-front-gate-store.ts";
>>>>>>> cbbf01e (feat(server): add front-gate leak scanners, SQLite v5 store, core service, and boundary guard (#96))

export interface SqliteMigration {
  readonly version: number;
  readonly name: string;
  readonly up: (db: DatabaseSync) => void;
}

export const SQLITE_MIGRATIONS: readonly SqliteMigration[] = [
  {
    version: 1,
    name: "segment_1_initial_schema",
    up(db: DatabaseSync): void {
      db.exec(`
        CREATE TABLE machines (
          machine_code TEXT PRIMARY KEY,
          hc_machine_id TEXT NOT NULL,
          hc_session TEXT NOT NULL,
          last_hc_name TEXT NOT NULL,
          created_at TEXT NOT NULL,
          UNIQUE(hc_machine_id, hc_session)
        ) STRICT;

        CREATE TABLE agent_records (
          agent_id TEXT PRIMARY KEY,
          terminal_id TEXT NOT NULL,
          machine_code TEXT NOT NULL,
          provider TEXT NOT NULL,
          read_up_to_turn INTEGER NOT NULL DEFAULT 0,
          crashed_at TEXT,
          crash_expires_at TEXT,
          last_project_id TEXT,
          last_project_kind TEXT,
          last_project_name TEXT,
          last_name TEXT,
          updated_at TEXT NOT NULL
        ) STRICT;

        CREATE TABLE credentials (
          token_hash TEXT PRIMARY KEY,
          identity_kind TEXT NOT NULL,
          identity_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          expires_at TEXT,
          revoked_at TEXT
        ) STRICT;

        CREATE TABLE one_time_codes (
          code_hash TEXT PRIMARY KEY,
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          consumed_at TEXT
        ) STRICT;

        CREATE TABLE board_events (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          kind TEXT NOT NULL,
          server_time TEXT NOT NULL,
          payload_json TEXT NOT NULL
        ) STRICT;

        CREATE INDEX idx_board_events_time ON board_events(server_time);
        CREATE INDEX idx_agent_records_crash_exp ON agent_records(crash_expires_at);
      `);
    },
  },
  {
    version: 2,
    name: "segment_3_conversation_sessions",
    up(db: DatabaseSync): void {
      db.exec(`
        CREATE TABLE conversation_sessions (
          agent_id TEXT NOT NULL,
          session_id TEXT NOT NULL,
          session_order INTEGER NOT NULL,
          provider TEXT NOT NULL,
          file_path TEXT,
          full_file_path TEXT,
          started_at TEXT NOT NULL,
          last_activity_at TEXT NOT NULL,
          title TEXT,
          is_current INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (agent_id, session_id)
        ) STRICT;

        CREATE INDEX idx_conv_sessions_agent_order
          ON conversation_sessions(agent_id, session_order);
      `);
    },
  },
  {
    version: 3,
    name: "segment_5_credential_origin_and_revocation",
    up(db: DatabaseSync): void {
      db.exec(`
        ALTER TABLE credentials
          ADD COLUMN origin TEXT NOT NULL DEFAULT 'owner_cli_file';
        ALTER TABLE credentials
          ADD COLUMN bound_agent_id TEXT;
        ALTER TABLE credentials
          ADD COLUMN is_worker_role INTEGER NOT NULL DEFAULT 0;
        CREATE INDEX idx_credentials_bound_agent
          ON credentials(bound_agent_id);

        CREATE TABLE staged_hook_assets (
          agent_id TEXT PRIMARY KEY,
          location TEXT NOT NULL,
          machine_name TEXT,
          dir_path TEXT NOT NULL,
          created_at TEXT NOT NULL
        ) STRICT;
      `);
    },
  },
  {
    version: 4,
    name: "segment_7_hub_state",
    up(db: DatabaseSync): void {
      db.exec(MIGRATION_V4_HUB_SQL);
    },
  },
  {
    version: 5,
    name: "segment_7_hub_inbox_drop_audit",
    up(db: DatabaseSync): void {
      db.exec(MIGRATION_V5_HUB_INBOX_DROP_AUDIT_SQL);
    },
  },
  {
    version: 6,
    name: "segment_6_front_gate",
    up(db: DatabaseSync): void {
      db.exec(MIGRATION_V5_FRONT_GATE_SQL);
    },
  },
];

const UserVersionRowSchema = z.object({
  user_version: z.number().int().nonnegative(),
});

function readUserVersion(db: DatabaseSync): number {
  const row = db.prepare("PRAGMA user_version").get();
  return UserVersionRowSchema.parse(row).user_version;
}

function escapeSqlLiteral(value: string): string {
  return value.replaceAll("'", "''");
}

function backupBeforeMigration(
  db: DatabaseSync,
  backupsDir: string,
  fromVersion: number,
  now: Date,
): string {
  mkdirSync(backupsDir, { recursive: true, mode: 0o700 });
  const stamp = now.toISOString().replaceAll(":", "-").replaceAll(".", "-");
  const backupPath = join(
    backupsDir,
    `backup-v${String(fromVersion)}-${stamp}.sqlite`,
  );
  db.exec(`VACUUM INTO '${escapeSqlLiteral(backupPath)}'`);
  chmodSync(backupPath, 0o600);
  return backupPath;
}

export interface MigrationRunResult {
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly appliedVersions: readonly number[];
  readonly backupPath: string | null;
}

export function runSqliteMigrations(options: {
  readonly db: DatabaseSync;
  readonly dbFile: string;
  readonly backupsDir: string;
  readonly migrations?: readonly SqliteMigration[];
  readonly now?: () => Date;
}): MigrationRunResult {
  const migrations = options.migrations ?? SQLITE_MIGRATIONS;
  const targetVersion = migrations[migrations.length - 1]?.version ?? 0;
  const fromVersion = readUserVersion(options.db);

  if (fromVersion > targetVersion) {
    throw new Error(
      `Database user_version ${String(fromVersion)} is newer than supported schema version ${String(targetVersion)}`,
    );
  }
  if (fromVersion === targetVersion) {
    return {
      fromVersion,
      toVersion: targetVersion,
      appliedVersions: [],
      backupPath: null,
    };
  }

  const now = options.now ?? (() => new Date());
  const isFileBacked = options.dbFile !== ":memory:";
  const backupPath =
    fromVersion > 0 && isFileBacked
      ? backupBeforeMigration(options.db, options.backupsDir, fromVersion, now())
      : null;

  const appliedVersions: number[] = [];
  const pending = migrations.filter((m) => m.version > fromVersion);

  for (const migration of pending) {
    options.db.exec("BEGIN IMMEDIATE");
    try {
      migration.up(options.db);
      options.db.exec(`PRAGMA user_version = ${String(migration.version)}`);
      options.db.exec("COMMIT");
      appliedVersions.push(migration.version);
    } catch (err: unknown) {
      options.db.exec("ROLLBACK");
      throw err;
    }
  }

  return {
    fromVersion,
    toVersion: targetVersion,
    appliedVersions,
    backupPath,
  };
}
