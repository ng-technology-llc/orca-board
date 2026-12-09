// #266 验收用：直接读库里的范围锁表（只读查询）。
// 表名认 scope_locks（ADR 0023 原文）或 hub_scope_locks（中枢表的惯用前缀），要带 work_group_id 列；
// 持锁和排队的行都数。
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";

const CountRow = z.object({ n: z.number().int() });
const TableNameRow = z.object({ name: z.string() });

const LIST_SCOPE_LOCK_TABLES_SQL =
  "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('scope_locks', 'hub_scope_locks')";
const COUNT_SCOPE_LOCKS_SQL = "SELECT COUNT(*) AS n FROM scope_locks WHERE work_group_id = ?";
const COUNT_HUB_SCOPE_LOCKS_SQL = "SELECT COUNT(*) AS n FROM hub_scope_locks WHERE work_group_id = ?";

function countInTable(db: DatabaseSync, table: string, workGroupId: string): number {
  if (table === "scope_locks") return CountRow.parse(db.prepare(COUNT_SCOPE_LOCKS_SQL).get(workGroupId)).n;
  if (table === "hub_scope_locks") return CountRow.parse(db.prepare(COUNT_HUB_SCOPE_LOCKS_SQL).get(workGroupId)).n;
  return 0;
}

/** 在已打开的连接上数（模拟环境的内存库用这个）。 */
export function countScopeLockRowsInDb(db: DatabaseSync, workGroupId: string): number {
  const tables = db.prepare(LIST_SCOPE_LOCK_TABLES_SQL).all().map((row) => TableNameRow.parse(row).name);
  return tables.reduce((sum, table) => sum + countInTable(db, table, workGroupId), 0);
}

/** 按库文件开单独连接数，用完即关。 */
export function countScopeLockRows(dbFile: string, workGroupId: string): number {
  const db = new DatabaseSync(dbFile);
  try {
    return countScopeLockRowsInDb(db, workGroupId);
  } finally {
    db.close();
  }
}
