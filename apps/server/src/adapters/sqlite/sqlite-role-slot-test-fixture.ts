// #259 验收用：直接读库文件里的凭证表与退役表（只读查询，开单独连接，用完即关）。
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";

const CountRow = z.object({ n: z.number().int() });
const RetiringRow = z.object({
  role_instance_id: z.string(), agent_id: z.string().nullable(), role_slot_key: z.string(), stop_completed: z.number().int(),
});

export type RetiringRowView = z.infer<typeof RetiringRow>;

export function countValidCredentials(dbFile: string, agentId: string): number {
  const db = new DatabaseSync(dbFile);
  try {
    const row = db.prepare("SELECT COUNT(*) AS n FROM credentials WHERE bound_agent_id = ? AND revoked_at IS NULL").get(agentId);
    return CountRow.parse(row).n;
  } finally {
    db.close();
  }
}

export function listRetiringRows(dbFile: string, roleSlotKey: string): readonly RetiringRowView[] {
  const db = new DatabaseSync(dbFile);
  try {
    return db
      .prepare("SELECT * FROM hub_retiring_role_instances WHERE role_slot_key = ?")
      .all(roleSlotKey)
      .map((row) => RetiringRow.parse(row));
  } finally {
    db.close();
  }
}
