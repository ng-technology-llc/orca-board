// #283 验收用：只读查库的小工具（不改库）。
// 测试不假定本单新表叫什么：封存记录按「库里存着这几个值」去找（整库字节里搜，不拼动态 SQL）；
// hub_events、hub_task_token_cursors 是主干已有的表。
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";

const EventRow = z.object({
  event_id: z.string(),
  source_key: z.string().nullable(),
  subject_key: z.string().nullable(),
  trigger_event: z.string(),
  work_group_id: z.string().nullable(),
  payload_json: z.string(),
});
export type HubEventIdentityRow = z.infer<typeof EventRow>;
const SumRow = z.object({ n: z.number().nullable() });

function withDb<T>(dbOrFile: DatabaseSync | string, work: (db: DatabaseSync) => T): T {
  if (typeof dbOrFile !== "string") return work(dbOrFile);
  const db = new DatabaseSync(dbOrFile, { readOnly: true });
  try {
    return work(db);
  } finally {
    db.close();
  }
}

/** 整个库（含所有表的页）里能找到这些字符串值（serialize 出整库字节再搜）。 */
export function dbStoresAll(dbOrFile: DatabaseSync | string, needles: readonly string[]): boolean {
  return withDb(dbOrFile, (db) => {
    const bytes = Buffer.from(db.serialize());
    return needles.every((needle) => bytes.includes(Buffer.from(needle, "utf8")));
  });
}

export function readHubEventIdentityRows(dbOrFile: DatabaseSync | string, workGroupId?: string): readonly HubEventIdentityRow[] {
  return withDb(dbOrFile, (db) =>
    db.prepare("SELECT event_id, source_key, subject_key, trigger_event, work_group_id, payload_json FROM hub_events ORDER BY event_seq")
      .all()
      .map((r) => EventRow.parse(r))
      .filter((r) => workGroupId === undefined || r.work_group_id === workGroupId),
  );
}

/** 某工作组在记账游标表里累计的 token（主干 4c 的表）。 */
export function sumTokenCursorTotals(dbOrFile: DatabaseSync | string, workGroupId: string): number {
  return withDb(dbOrFile, (db) => SumRow.parse(db.prepare("SELECT SUM(total_tokens) AS n FROM hub_task_token_cursors WHERE work_group_id = ?").get(workGroupId)).n ?? 0);
}
