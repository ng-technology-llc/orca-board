import type { DatabaseSync } from "node:sqlite";
import {
  IsolationCheckFailureSchema,
  IsolationStateSchema,
  MachineCodeSchema,
  MachineIsolationStatusSchema,
  parseJson,
  type MachineIsolationStatus,
} from "@orca-board/contract";
import { z } from "zod";

export const MIGRATION_V8_FRONT_GATE_ISOLATION_SQL = `
  CREATE TABLE front_gate_isolation_status (
    machine_code TEXT PRIMARY KEY,
    machine_label TEXT,
    state TEXT NOT NULL,
    checked_at TEXT,
    failed_checks_json TEXT NOT NULL,
    dispatch_halted INTEGER NOT NULL,
    updated_at TEXT NOT NULL
  ) STRICT;
`;

const FailedChecksArraySchema = z.array(IsolationCheckFailureSchema).max(50);

const IsolationStatusRowSchema = z.object({
  machine_code: MachineCodeSchema,
  machine_label: z.string().min(1).max(120).nullable(),
  state: IsolationStateSchema,
  checked_at: z.string().nullable(),
  failed_checks_json: z.string(),
  dispatch_halted: z.number().int().min(0).max(1),
});

const SELECT_ALL_ISOLATION_SQL =
  "SELECT machine_code, machine_label, state, checked_at, failed_checks_json, dispatch_halted FROM front_gate_isolation_status ORDER BY machine_code ASC";

const DELETE_ALL_ISOLATION_SQL = "DELETE FROM front_gate_isolation_status";

const UPSERT_ISOLATION_SQL = `
  INSERT INTO front_gate_isolation_status (
    machine_code, machine_label, state, checked_at, failed_checks_json, dispatch_halted, updated_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(machine_code) DO UPDATE SET
    machine_label = excluded.machine_label,
    state = excluded.state,
    checked_at = excluded.checked_at,
    failed_checks_json = excluded.failed_checks_json,
    dispatch_halted = excluded.dispatch_halted,
    updated_at = excluded.updated_at
`;

function mapIsolationRow(
  row: z.infer<typeof IsolationStatusRowSchema>,
): MachineIsolationStatus {
  return MachineIsolationStatusSchema.parse({
    machineCode: row.machine_code,
    machineLabel: row.machine_label,
    state: row.state,
    checkedAt: row.checked_at,
    failedChecks: parseJson(row.failed_checks_json, FailedChecksArraySchema),
    dispatchHalted: row.dispatch_halted === 1,
  });
}

export class SqliteIsolationStatusRepo {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  listIsolationStatuses(): readonly MachineIsolationStatus[] {
    return this.db
      .prepare(SELECT_ALL_ISOLATION_SQL)
      .all()
      .map((row) => mapIsolationRow(IsolationStatusRowSchema.parse(row)));
  }

  upsertIsolationStatus(
    status: MachineIsolationStatus,
    updatedAt: string,
  ): void {
    const parsed = MachineIsolationStatusSchema.parse(status);
    this.db.prepare(UPSERT_ISOLATION_SQL).run(
      parsed.machineCode,
      parsed.machineLabel,
      parsed.state,
      parsed.checkedAt,
      JSON.stringify(parsed.failedChecks),
      parsed.dispatchHalted ? 1 : 0,
      updatedAt,
    );
  }

  replaceIsolationStatuses(
    statuses: readonly MachineIsolationStatus[],
    updatedAt: string,
  ): void {
    const validated = statuses.map((item) =>
      MachineIsolationStatusSchema.parse(item),
    );
    this.db.exec("BEGIN IMMEDIATE");
    try {
      this.db.prepare(DELETE_ALL_ISOLATION_SQL).run();
      const stmt = this.db.prepare(UPSERT_ISOLATION_SQL);
      for (const parsed of validated) {
        stmt.run(
          parsed.machineCode,
          parsed.machineLabel,
          parsed.state,
          parsed.checkedAt,
          JSON.stringify(parsed.failedChecks),
          parsed.dispatchHalted ? 1 : 0,
          updatedAt,
        );
      }
      this.db.exec("COMMIT");
    } catch (err: unknown) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }
}
