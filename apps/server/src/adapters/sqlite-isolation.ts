import type { DatabaseSync } from "node:sqlite";
import {
  IsolationStatusOutputSchema,
  parseJson,
  type IsolationStatusOutput,
} from "@orca-board/contract";
import { z } from "zod";

export const MIGRATION_V8_ISOLATION_STATUS_SQL = `
  CREATE TABLE isolation_status (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    state TEXT NOT NULL,
    ai_account_installed INTEGER NOT NULL,
    self_check_passed INTEGER NOT NULL,
    banner_red INTEGER NOT NULL,
    machine_code TEXT,
    machine_label TEXT,
    checked_at TEXT,
    failed_check_name TEXT,
    checks_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  ) STRICT;
`;

export interface IsolationStoragePort {
  getStatus(): IsolationStatusOutput | null;
  saveStatus(status: IsolationStatusOutput): void;
}

const IsolationStatusRowSchema = z.object({
  state: z.string(),
  ai_account_installed: z.number().int(),
  self_check_passed: z.number().int(),
  banner_red: z.number().int(),
  machine_code: z.string().nullable(),
  machine_label: z.string().nullable(),
  checked_at: z.string().nullable(),
  failed_check_name: z.string().nullable(),
  checks_json: z.string(),
  updated_at: z.string(),
});

const ChecksArraySchema = IsolationStatusOutputSchema.shape.checks;

export class SqliteIsolationRepo implements IsolationStoragePort {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  getStatus(): IsolationStatusOutput | null {
    const raw = this.db
      .prepare(
        `SELECT state, ai_account_installed, self_check_passed, banner_red,
                machine_code, machine_label, checked_at, failed_check_name,
                checks_json, updated_at
           FROM isolation_status
          WHERE id = 1`,
      )
      .get();
    if (raw === undefined) return null;
    const row = IsolationStatusRowSchema.parse(raw);
    const checks = parseJson(row.checks_json, ChecksArraySchema);
    return IsolationStatusOutputSchema.parse({
      serverTime: row.updated_at,
      state: row.state,
      aiAccountInstalled: row.ai_account_installed === 1,
      selfCheckPassed: row.self_check_passed === 1,
      bannerRed: row.banner_red === 1,
      machineCode: row.machine_code,
      machineLabel: row.machine_label,
      checkedAt: row.checked_at,
      failedCheckName: row.failed_check_name,
      checks,
    });
  }

  saveStatus(status: IsolationStatusOutput): void {
    const validated = IsolationStatusOutputSchema.parse(status);
    this.db
      .prepare(
        `INSERT INTO isolation_status (
           id, state, ai_account_installed, self_check_passed, banner_red,
           machine_code, machine_label, checked_at, failed_check_name,
           checks_json, updated_at
         ) VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           state = excluded.state,
           ai_account_installed = excluded.ai_account_installed,
           self_check_passed = excluded.self_check_passed,
           banner_red = excluded.banner_red,
           machine_code = excluded.machine_code,
           machine_label = excluded.machine_label,
           checked_at = excluded.checked_at,
           failed_check_name = excluded.failed_check_name,
           checks_json = excluded.checks_json,
           updated_at = excluded.updated_at`,
      )
      .run(
        validated.state,
        validated.aiAccountInstalled ? 1 : 0,
        validated.selfCheckPassed ? 1 : 0,
        validated.bannerRed ? 1 : 0,
        validated.machineCode,
        validated.machineLabel,
        validated.checkedAt,
        validated.failedCheckName,
        JSON.stringify(validated.checks),
        validated.serverTime,
      );
  }
}
