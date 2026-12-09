// #266 验收用：直接读库里的范围锁表 hub_scope_locks（只读查询）。
// 表要带 work_group_id 列；持锁和排队的组都有行，这里不分持有还是排队，只数该组的行。
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";

const CountRow = z.object({ n: z.number().int() });
const COUNT_SCOPE_LOCK_ROWS_SQL = "SELECT COUNT(*) AS n FROM hub_scope_locks WHERE work_group_id = ?";

/** 在已打开的连接上数（模拟环境的内存库用这个）。 */
export function countScopeLockRowsInDb(db: DatabaseSync, workGroupId: string): number {
  return CountRow.parse(db.prepare(COUNT_SCOPE_LOCK_ROWS_SQL).get(workGroupId)).n;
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
