// #283 通用②：本单改库表（approved_commit_sha、封存表、预算 / 记账字段、退役实例的对话文件路径等）时，
// 用主干现有迁移造一份旧库、本单可能碰到的每张表都放样例行，升级到本单迁移后已有行数和关键字段不变。
// 主干最后一条迁移按名字从迁移清单里找（segment_7_fast_lane_states_and_scope_locks），不写死版本号；
// 升级只跑到本单自己的迁移为止：假定本单迁移紧接主干最后一条、共 THIS_TICKET_MIGRATIONS 条（本单加了几条就改这一个数）。
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, expect, it } from "vitest";
import { z } from "zod";
import { SQLITE_MIGRATIONS, runSqliteMigrations } from "../sqlite-migrations.ts";

const MAIN_LAST_MIGRATION_NAME = "segment_7_fast_lane_states_and_scope_locks";
const THIS_TICKET_MIGRATIONS = 1;
const T0 = "2026-12-01T00:00:00.000Z";
const PROJECT = "repo:0123456789abcdef01234567";
const WG_FAST = "m1:wgupg283a";
const WG_FULL = "m1:wgupg283b";
const WORKER_SLOT = `slot:wg:${WG_FAST}:st:283:worker`;
const SHA = "2832832832832832832832832832832832832830";

const ALL_SUB_TASK_STATES = [
  "queued", "awaiting_acceptance_tests", "working", "awaiting_ci", "awaiting_verification", "awaiting_merge",
  "awaiting_owner_merge_approval", "merging", "merged", "rework_required", "diagnosing", "halted", "cancelled",
  "escalated_to_full_track", "stopped_for_owner",
] as const;

const workDir = mkdtempSync(join(tmpdir(), "orca-283-upgrade-"));
afterAll(() => { rmSync(workDir, { recursive: true, force: true }); });

const UserVersionRow = z.object({ user_version: z.number().int() });
const readUserVersion = (db: DatabaseSync): number => UserVersionRow.parse(db.prepare("PRAGMA user_version").get()).user_version;

// 每张表只取主干旧库里就有的列：升级前后必须原样不变。
const KEY_QUERIES: Readonly<Record<string, string>> = {
  hub_work_groups: "SELECT work_group_id, project_id, issue_number, track, state, state_epoch, pre_halt_state, queue_halted, halted_reason FROM hub_work_groups ORDER BY work_group_id",
  hub_sub_tasks: "SELECT work_group_id, issue_number, project_id, state, state_epoch, pre_halt_state, pr_number, head_sha, desired_action FROM hub_sub_tasks ORDER BY work_group_id, issue_number",
  hub_roles: "SELECT role_slot_key, role, agent_id, terminal_id, desired_state, confirmed_state, instance_generation, spawn_reason FROM hub_roles ORDER BY role_slot_key",
  hub_retiring_role_instances: "SELECT role_instance_id, agent_id, role_slot_key, work_group_id, stop_reason, stop_completed, token_sync_done, retry_count FROM hub_retiring_role_instances ORDER BY role_instance_id",
  hub_task_accounting: "SELECT work_group_id, owner_interventions, elapsed_ms, rework_rounds, post_merge_issues, transcript_unreadable_count, usage_incomplete FROM hub_task_accounting ORDER BY work_group_id",
  hub_task_token_cursors: "SELECT work_group_id, role_instance_id, byte_offset, sync_needed, input_tokens, output_tokens, total_tokens, seen_message_ids_json FROM hub_task_token_cursors ORDER BY work_group_id, role_instance_id",
  hub_scope_locks: "SELECT * FROM hub_scope_locks ORDER BY work_group_id",
  hub_events: "SELECT event_id, source_key, queue_key, layer, trigger_event, work_group_id, subject_key, payload_json, status FROM hub_events ORDER BY event_seq",
  hub_alerts: "SELECT alert_id, kind, severity, work_group_id, payload_json, resolved_at FROM hub_alerts ORDER BY alert_id",
  hub_counter_groups: "SELECT scope_key, group_key, trigger_count FROM hub_counter_groups ORDER BY scope_key, group_key",
};

function readKeyRows(db: DatabaseSync): Record<string, readonly unknown[]> {
  return Object.fromEntries(Object.entries(KEY_QUERIES).map(([table, sql]) => [table, db.prepare(sql).all().map((r) => ({ ...r }))]));
}

function seedScopeLock(db: DatabaseSync): void {
  db.exec(`INSERT INTO hub_scope_locks (work_group_id, project_id, allowed_paths_json, status, queue_seq, requested_at, acquired_at) VALUES
    ('${WG_FAST}', '${PROJECT}', '["apps/server/src/demo/widget.ts"]', 'held', 1, '${T0}', '${T0}'),
    ('${WG_FULL}', '${PROJECT}', '["apps/server/src/demo/widget.ts"]', 'queued', 2, '${T0}', NULL)`);
}

function seedSampleRows(db: DatabaseSync): void {
  db.exec(`
    INSERT INTO hub_work_groups (work_group_id, project_id, issue_number, track, state, pre_halt_state, halted_reason, updated_at) VALUES
      ('${WG_FAST}', '${PROJECT}', 283, 'fast_track', 'executing', NULL, NULL, '${T0}'),
      ('${WG_FULL}', '${PROJECT}', 284, 'full', 'stopped_for_owner', NULL, NULL, '${T0}');
    INSERT INTO hub_roles (role_slot_key, project_id, work_group_id, issue_number, role, agent_id, terminal_id, desired_state, confirmed_state, started_at, timeout_at, max_wake_count, max_bypass_turn_count, instance_generation, spawn_reason, updated_at) VALUES
      ('${WORKER_SLOT}', '${PROJECT}', '${WG_FAST}', 283, 'worker', 'm1:upg283w', 'm1:upg283w', 'running', 'running', '${T0}', '2026-12-02T00:00:00.000Z', 6, 2, 2, 'stuck_restart', '${T0}');
    INSERT INTO hub_retiring_role_instances (role_instance_id, agent_id, terminal_id, role_slot_key, work_group_id, stop_reason, stop_completed, token_sync_done, retry_count, created_at, updated_at) VALUES
      ('ri:upg283old', 'm1:upg283w0', 'm1:upg283w0', '${WORKER_SLOT}', '${WG_FAST}', 'stuck_restart', 1, 0, 2, '${T0}', '${T0}');
    INSERT INTO hub_task_accounting (work_group_id, owner_interventions, elapsed_ms, rework_rounds, post_merge_issues, transcript_unreadable_count, usage_incomplete, updated_at) VALUES
      ('${WG_FAST}', 1, 120000, 1, 0, 1, 1, '${T0}');
    INSERT INTO hub_task_token_cursors (work_group_id, role_instance_id, byte_offset, sync_needed, input_tokens, output_tokens, total_tokens, seen_message_ids_json, updated_at) VALUES
      ('${WG_FAST}', 'ri:upg283old', 4096, 1, 1200, 300, 1500, '["msg_1"]', '${T0}');
    INSERT INTO hub_events (event_id, source_key, queue_key, layer, trigger_event, project_id, work_group_id, issue_number, subject_key, payload_json, status, created_at) VALUES
      ('ev:upg283-1', NULL, 'wg:${WG_FAST}', 'sub_task', 'merge_gate_passed_awaiting_owner', '${PROJECT}', '${WG_FAST}', 283, '7:${SHA}', '{"commitSha":"${SHA}","prNumber":7}', 'processed', '${T0}'),
      ('ev:upg283-2', 'gh:sub_task:ci_passed', 'wg:${WG_FAST}', 'sub_task', 'ci_passed', '${PROJECT}', '${WG_FAST}', 283, '7:${SHA}', '{"headSha":"${SHA}"}', 'pending', '${T0}');
    INSERT INTO hub_alerts (alert_id, kind, severity, project_id, work_group_id, issue_number, agent_id, payload_json, created_at) VALUES
      ('al:upg283-1', 'circuit_breaker_tripped', 'critical', '${PROJECT}', '${WG_FULL}', NULL, NULL, '{"reason":"rework_limit","count":3,"limit":2}', '${T0}');
    INSERT INTO hub_counter_groups (scope_key, group_key, trigger_count, updated_at) VALUES ('st:${WG_FAST}:283', 'fast_track_rework', 1, '${T0}');
  `);
  const insertSt = db.prepare("INSERT INTO hub_sub_tasks (work_group_id, issue_number, project_id, state, pr_number, head_sha, desired_action, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)");
  ALL_SUB_TASK_STATES.forEach((state, i) => {
    insertSt.run(WG_FAST, 283 + i, PROJECT, state, i % 3 === 0 ? null : 7, i % 3 === 0 ? null : SHA, state === "merging" ? "execute_rebase_merge" : null, T0);
  });
  seedScopeLock(db);
}

it("#283 通用② 用主干现有迁移造的旧库放样例行，升级到本单迁移后已有行数和关键字段不变", () => {
  const mainLast = SQLITE_MIGRATIONS.find((m) => m.name === MAIN_LAST_MIGRATION_NAME);
  expect(mainLast, `迁移清单里应有主干最后一条 ${MAIN_LAST_MIGRATION_NAME}`).toBeDefined();
  const mainLastVersion = mainLast?.version ?? 0;
  const thisTicketLastVersion = mainLastVersion + THIS_TICKET_MIGRATIONS;

  const dbFile = join(workDir, "hub-old.sqlite");
  const backupsDir = join(workDir, "backups");
  const oldDb = new DatabaseSync(dbFile);
  runSqliteMigrations({ db: oldDb, dbFile, backupsDir, migrations: SQLITE_MIGRATIONS.filter((m) => m.version <= mainLastVersion) });
  expect(readUserVersion(oldDb)).toBe(mainLastVersion);
  seedSampleRows(oldDb);
  const before = readKeyRows(oldDb);
  for (const [table, rows] of Object.entries(before)) expect(rows.length, `旧库 ${table} 应有样例行`).toBeGreaterThan(0);
  oldDb.close();

  const upgraded = new DatabaseSync(dbFile);
  upgraded.exec("PRAGMA foreign_keys = ON");
  const result = runSqliteMigrations({ db: upgraded, dbFile, backupsDir, migrations: SQLITE_MIGRATIONS.filter((m) => m.version <= thisTicketLastVersion) });
  expect(result.fromVersion).toBe(mainLastVersion);
  expect(readKeyRows(upgraded), "升级后已有行数和关键字段不变").toEqual(before);
  upgraded.close();
});
