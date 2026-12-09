import type { DatabaseSync } from "node:sqlite";
import { MIGRATION_V9_TASK_ACCOUNTING_SQL } from "./sqlite-task-accounting.ts";

export interface SqliteMigration {
  readonly version: number;
  readonly name: string;
  readonly up: (db: DatabaseSync) => void;
}

/**
 * Append-only migration registry for storage modules under `adapters/sqlite/`.
 * Kept unfrozen so callers and tests can register folder migrations before
 * `sqlite-migrations.ts` composes `SQLITE_MIGRATIONS`.
 */
export const SQLITE_FOLDER_MIGRATIONS: SqliteMigration[] = [
  {
    version: 9,
    name: "segment_7_task_accounting",
    up(db: DatabaseSync): void {
      db.exec(MIGRATION_V9_TASK_ACCOUNTING_SQL);
    },
  },
];
