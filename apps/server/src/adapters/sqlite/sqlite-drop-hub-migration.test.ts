import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { z } from "zod";
import { SQLITE_MIGRATIONS, runSqliteMigrations } from "../sqlite-migrations.ts";

const NameRowSchema = z.object({ name: z.string() });

function listUserTables(db: DatabaseSync): string[] {
  return db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY name")
    .all()
    .map((row) => NameRowSchema.parse(row).name);
}

it("drops all hub_ and per-task accounting tables when upgrading from v14 while keeping non-hub data", () => {
  const db = new DatabaseSync(":memory:");
  try {
    runSqliteMigrations({
      db,
      dbFile: ":memory:",
      backupsDir: "",
      migrations: SQLITE_MIGRATIONS.filter((m) => m.version <= 14),
    });
    expect(listUserTables(db).filter((t) => t.startsWith("hub_"))).toHaveLength(20);

    db.exec(`
      INSERT INTO machines (machine_code, hc_machine_id, hc_session, last_hc_name, created_at)
      VALUES ('m1', 'hc-1', 'default', 'box-1', '2026-12-09T00:00:00.000Z');
      INSERT INTO hub_task_accounting (work_group_id, updated_at)
      VALUES ('m1:wg-1', '2026-12-09T00:00:00.000Z');
    `);

    const upgrade = runSqliteMigrations({
      db,
      dbFile: ":memory:",
      backupsDir: "",
      migrations: SQLITE_MIGRATIONS.filter((m) => m.version <= 15),
    });
    expect(upgrade.fromVersion).toBe(14);
    expect(upgrade.appliedVersions).toEqual([15]);
    expect(listUserTables(db).filter((t) => t.startsWith("hub_"))).toEqual([]);
    expect(
      db.prepare("SELECT machine_code FROM machines WHERE hc_machine_id = ?").get("hc-1"),
    ).toEqual({ machine_code: "m1" });
  } finally {
    db.close();
  }
});
