// #242 验收测试用的只读辅助：按库文件路径另开一个只读连接，原样读 front_gate_pushed_commits 的行。
// node:sqlite 只许 adapters/(front-gate/)?sqlite-*.ts 引用，所以读表这一小段放在这里，由测试引用。
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";

const COUNT_PUSHED_COMMITS_SQL = "SELECT COUNT(*) AS cnt FROM front_gate_pushed_commits";
const SELECT_PUSHED_COMMITS_SQL = "SELECT * FROM front_gate_pushed_commits";
const RowsSchema = z.array(z.record(z.string(), z.unknown()));
const CountSchema = z.object({ cnt: z.number().int().nonnegative() });

export function countFrontGatePushedCommitRows(dbFile: string): number {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    return CountSchema.parse(db.prepare(COUNT_PUSHED_COMMITS_SQL).get()).cnt;
  } finally {
    db.close();
  }
}

export function readFrontGatePushedCommitRows(dbFile: string): Array<Record<string, unknown>> {
  const db = new DatabaseSync(dbFile, { readOnly: true });
  try {
    return RowsSchema.parse(db.prepare(SELECT_PUSHED_COMMITS_SQL).all());
  } finally {
    db.close();
  }
}
