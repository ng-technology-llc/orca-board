// #260 通用②：本单若改了中枢库表（比如给小工单加声明式动作列），旧库升级后已有行数和关键字段必须不变。
// 旧库用主干现有迁移（版本 <= 8）造出来，放样例行后再用当前完整迁移清单升级；没加迁移时这条也成立。
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, expect, it } from "vitest";
import { WorkGroupIdSchema } from "@orca-board/contract";
import { z } from "zod";
import { SQLITE_MIGRATIONS, runSqliteMigrations } from "../sqlite-migrations.ts";
import { createSqliteStore } from "../sqlite-store.ts";

const MAIN_LAST_VERSION = 8;
const T0 = "2026-12-01T00:00:00.000Z";
const PROJECT = "repo:0123456789abcdef01234567";
const WG_FAST = "m1:wgupg01";
const WG_FULL = "m1:wgupg02";
const WORKER_SLOT = `slot:wg:${WG_FAST}:st:201:worker`;

const workDir = mkdtempSync(join(tmpdir(), "orca-260-upgrade-"));
afterAll(() => { rmSync(workDir, { recursive: true, force: true }); });

const UserVersionRowSchema = z.object({ user_version: z.number().int() });
const readUserVersion = (db: DatabaseSync): number => UserVersionRowSchema.parse(db.prepare("PRAGMA user_version").get()).user_version;

// 每张表只取主干旧库里就有的列：这些列升级前后必须原样不变。
const KEY_QUERIES: Readonly<Record<string, string>> = {
  hub_work_groups: "SELECT work_group_id, project_id, issue_number, track, state, state_epoch, queue_halted FROM hub_work_groups ORDER BY work_group_id",
  hub_sub_tasks: "SELECT work_group_id, issue_number, state, state_epoch, pre_halt_state, pr_number, head_sha FROM hub_sub_tasks ORDER BY work_group_id, issue_number",
  hub_roles: "SELECT role_slot_key, role, agent_id, desired_state, confirmed_state, wake_count FROM hub_roles ORDER BY role_slot_key",
  hub_alarms: "SELECT alarm_key, role_slot_key, state, generation, due_at FROM hub_alarms ORDER BY alarm_key",
  hub_inbox_messages: "SELECT message_id, lock_key, rule_id, status, target_role FROM hub_inbox_messages ORDER BY message_id",
  hub_rule_counters: "SELECT scope_key, rule_id, trigger_count FROM hub_rule_counters ORDER BY scope_key, rule_id",
  hub_wake_locks: "SELECT lock_key, rule_id, scope_key, subject_key FROM hub_wake_locks ORDER BY lock_key",
  hub_events: "SELECT event_id, queue_key, layer, trigger_event, status FROM hub_events ORDER BY event_seq",
};

function readKeyRows(db: DatabaseSync): Record<string, readonly unknown[]> {
  return Object.fromEntries(Object.entries(KEY_QUERIES).map(([table, sql]) => [table, db.prepare(sql).all().map((r) => ({ ...r }))]));
}

function seedHubSampleRows(db: DatabaseSync): void {
  db.exec(`
    INSERT INTO hub_work_groups (work_group_id, project_id, issue_number, track, state, updated_at) VALUES
      ('${WG_FAST}', '${PROJECT}', 901, 'fast_track', 'executing', '${T0}'),
      ('${WG_FULL}', '${PROJECT}', 902, 'full', 'awaiting_plan', '${T0}');
    INSERT INTO hub_sub_tasks (work_group_id, issue_number, project_id, state, pr_number, head_sha, updated_at) VALUES
      ('${WG_FAST}', 201, '${PROJECT}', 'awaiting_ci', 11, 'aaaa111', '${T0}'),
      ('${WG_FAST}', 202, '${PROJECT}', 'rework_required', NULL, NULL, '${T0}');
    INSERT INTO hub_roles (role_slot_key, project_id, work_group_id, issue_number, role, agent_id, terminal_id, desired_state, confirmed_state, started_at, timeout_at, max_wake_count, max_bypass_turn_count, updated_at) VALUES
      ('${WORKER_SLOT}', '${PROJECT}', '${WG_FAST}', 201, 'worker', NULL, NULL, 'running', 'stopped', '${T0}', '2026-12-02T00:00:00.000Z', 6, 2, '${T0}');
    INSERT INTO hub_alarms (alarm_key, layer, project_id, work_group_id, issue_number, role_slot_key, armed_at, due_at, duration_ms, state, updated_at) VALUES
      ('alarm:upg-1', 'sub_task', '${PROJECT}', '${WG_FAST}', 201, '${WORKER_SLOT}', '${T0}', '2026-12-01T00:30:00.000Z', 1800000, 'armed', '${T0}');
    INSERT INTO hub_rule_counters (scope_key, rule_id, trigger_count, updated_at) VALUES
      ('st:${WG_FAST}:201', 'wr:st-ci-failed', 1, '${T0}');
    INSERT INTO hub_wake_locks (lock_key, rule_id, scope_key, subject_key, role_slot_key, created_at) VALUES
      ('wr:st-ci-failed|st:${WG_FAST}:201|7:aaaa111', 'wr:st-ci-failed', 'st:${WG_FAST}:201', '7:aaaa111', '${WORKER_SLOT}', '${T0}');
    INSERT INTO hub_inbox_messages (message_id, lock_key, role_slot_key, project_id, work_group_id, issue_number, target_role, rule_id, trigger_event, prompt_template_key, payload_json, status, created_at) VALUES
      ('msg:upg-1', 'wr:st-ci-failed|st:${WG_FAST}:201|7:aaaa111', '${WORKER_SLOT}', '${PROJECT}', '${WG_FAST}', 201, 'worker', 'wr:st-ci-failed', 'ci_failed', 'wake_worker_fix_ci', '{}', 'pending', '${T0}');
    INSERT INTO hub_events (event_id, queue_key, layer, trigger_event, project_id, work_group_id, issue_number, subject_key, payload_json, status, created_at) VALUES
      ('ev:upg-1', 'wg:${WG_FAST}', 'sub_task', 'ci_failed', '${PROJECT}', '${WG_FAST}', 201, '7:aaaa111', '{}', 'processed', '${T0}');
  `);
}

it("#260 通用② 用主干现有迁移造的旧库放中枢样例行，升级到当前版本后已有行数和关键字段不变，新列取默认", () => {
  const dbFile = join(workDir, "hub-old.sqlite");
  const backupsDir = join(workDir, "backups");
  const oldDb = new DatabaseSync(dbFile);
  runSqliteMigrations({
    db: oldDb, dbFile, backupsDir,
    migrations: SQLITE_MIGRATIONS.filter((m) => m.version <= MAIN_LAST_VERSION),
  });
  expect(readUserVersion(oldDb)).toBe(MAIN_LAST_VERSION);
  seedHubSampleRows(oldDb);
  const before = readKeyRows(oldDb);
  expect(before["hub_work_groups"]).toHaveLength(2);
  expect(before["hub_sub_tasks"]).toHaveLength(2);
  expect(before["hub_alarms"]).toHaveLength(1);
  expect(before["hub_inbox_messages"]).toHaveLength(1);
  oldDb.close();

  const upgraded = new DatabaseSync(dbFile);
  upgraded.exec("PRAGMA foreign_keys = ON");
  const result = runSqliteMigrations({ db: upgraded, dbFile, backupsDir });
  expect(result.fromVersion).toBe(MAIN_LAST_VERSION);
  expect(readKeyRows(upgraded)).toEqual(before);

  upgraded.close();

  // 经正式存储入口重新打开（迁移已是最新，不会再跑），中枢读取走存储自带的 hub 端口。
  const store = createSqliteStore({ dbFile, backupsDir });
  const hub = store.hub;
  const st = hub.getSubTask(WorkGroupIdSchema.parse(WG_FAST), 201);
  expect(st?.state).toBe("awaiting_ci");
  expect(st?.headSha).toBe("aaaa111");
  expect(st?.desiredAction ?? null).toBeNull();
  expect(hub.listSubTasks(WorkGroupIdSchema.parse(WG_FAST))).toHaveLength(2);
  store.close();

  const again = new DatabaseSync(dbFile);
  expect(runSqliteMigrations({ db: again, dbFile, backupsDir }).appliedVersions, "再次启动不应重跑").toEqual([]);
  expect(readKeyRows(again)).toEqual(before);
  again.close();
});
