// #266 通用②：本单若改了中枢库表（如状态列认新状态、加范围锁表），用主干现有迁移造的旧库升级后，
// 本单碰到的每张表已有行数和关键字段不变。
// 主干最后一条迁移按名字从迁移清单里找（segment_7_hub_rule_tracks），不写死版本号；
// 升级只跑到本单自己的迁移为止（假定本单的迁移紧接主干最后一条），不一路跑到最新，免得以后加表的单撞上。
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, expect, it } from "vitest";
import { z } from "zod";
import { SQLITE_MIGRATIONS, runSqliteMigrations } from "../sqlite-migrations.ts";

const MAIN_LAST_MIGRATION_NAME = "segment_7_hub_rule_tracks";
const T0 = "2026-12-01T00:00:00.000Z";
const PROJECT = "repo:0123456789abcdef01234567";
const WG_FAST = "m1:wgupg266a";
const WG_FULL = "m1:wgupg266b";
const WORKER_SLOT = `slot:wg:${WG_FAST}:st:201:worker`;
const VERIFIER_SLOT = `slot:wg:${WG_FAST}:st:201:verifier`;

const OLD_WORK_GROUP_STATES = [
  "awaiting_plan", "awaiting_blind_review", "awaiting_plan_briefing", "awaiting_owner_approval", "awaiting_scope_lock",
  "executing", "awaiting_audit", "awaiting_panel_review", "awaiting_divergence_decision", "awaiting_final_report",
  "completed", "disbanded", "halted",
] as const;
const OLD_SUB_TASK_STATES = [
  "queued", "awaiting_acceptance_tests", "working", "awaiting_ci", "awaiting_verification", "awaiting_merge",
  "merged", "rework_required", "diagnosing", "halted", "cancelled",
] as const;

const workDir = mkdtempSync(join(tmpdir(), "orca-266-upgrade-"));
afterAll(() => { rmSync(workDir, { recursive: true, force: true }); });

const UserVersionRow = z.object({ user_version: z.number().int() });
const readUserVersion = (db: DatabaseSync): number => UserVersionRow.parse(db.prepare("PRAGMA user_version").get()).user_version;

// 每张表只取主干旧库里就有的列：这些列升级前后必须原样不变。
const KEY_QUERIES: Readonly<Record<string, string>> = {
  hub_work_groups: "SELECT work_group_id, project_id, issue_number, track, state, state_epoch, pre_halt_state, queue_halted, halted_reason FROM hub_work_groups ORDER BY work_group_id",
  hub_sub_tasks: "SELECT work_group_id, issue_number, project_id, state, state_epoch, pre_halt_state, pr_number, head_sha, desired_action FROM hub_sub_tasks ORDER BY work_group_id, issue_number",
  hub_liaisons: "SELECT project_id, state, state_epoch, queue_halted FROM hub_liaisons ORDER BY project_id",
  hub_roles: "SELECT role_slot_key, role, agent_id, terminal_id, desired_state, confirmed_state, wake_count, instance_generation, spawn_reason FROM hub_roles ORDER BY role_slot_key",
  hub_retiring_role_instances: "SELECT role_instance_id, agent_id, role_slot_key, work_group_id, stop_reason, stop_completed FROM hub_retiring_role_instances ORDER BY role_instance_id",
  hub_inbox_messages: "SELECT message_id, lock_key, role_slot_key, work_group_id, rule_id, status, drop_reason FROM hub_inbox_messages ORDER BY message_id",
  hub_alarms: "SELECT alarm_key, role_slot_key, work_group_id, state, generation, due_at FROM hub_alarms ORDER BY alarm_key",
  hub_alerts: "SELECT alert_id, kind, severity, work_group_id, payload_json, resolved_at FROM hub_alerts ORDER BY alert_id",
  hub_events: "SELECT event_id, queue_key, layer, trigger_event, work_group_id, payload_json, status FROM hub_events ORDER BY event_seq",
  hub_counter_groups: "SELECT scope_key, group_key, trigger_count FROM hub_counter_groups ORDER BY scope_key, group_key",
};

function readKeyRows(db: DatabaseSync): Record<string, readonly unknown[]> {
  return Object.fromEntries(Object.entries(KEY_QUERIES).map(([table, sql]) => [table, db.prepare(sql).all().map((r) => ({ ...r }))]));
}

function seedSampleRows(db: DatabaseSync): void {
  const insertWg = db.prepare(
    "INSERT INTO hub_work_groups (work_group_id, project_id, issue_number, track, state, pre_halt_state, halted_reason, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );
  insertWg.run(WG_FAST, PROJECT, 901, "fast_track", "executing", null, null, T0);
  insertWg.run(WG_FULL, PROJECT, 902, "full", "halted", "awaiting_audit", "rework_limit", T0);
  OLD_WORK_GROUP_STATES.forEach((state, i) => {
    insertWg.run(`m1:wgupgst${String(i)}`, PROJECT, 1000 + i, i % 2 === 0 ? "full" : "fast_track", state, null, null, T0);
  });
  const insertSt = db.prepare(
    "INSERT INTO hub_sub_tasks (work_group_id, issue_number, project_id, state, pr_number, head_sha, desired_action, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
  );
  OLD_SUB_TASK_STATES.forEach((state, i) => {
    insertSt.run(WG_FAST, 201 + i, PROJECT, state, i % 3 === 0 ? null : 500 + i, i % 3 === 0 ? null : "aaaa111", i === 3 ? "poll_ci" : null, T0);
  });
  db.exec(`
    INSERT INTO hub_liaisons (project_id, state, updated_at) VALUES ('${PROJECT}', 'active', '${T0}');
    INSERT INTO hub_roles (role_slot_key, project_id, work_group_id, issue_number, role, agent_id, terminal_id, desired_state, confirmed_state, started_at, timeout_at, max_wake_count, max_bypass_turn_count, instance_generation, spawn_reason, updated_at) VALUES
      ('${WORKER_SLOT}', '${PROJECT}', '${WG_FAST}', 201, 'worker', 'm1:upgw1', 'm1:upgw1', 'running', 'running', '${T0}', '2026-12-02T00:00:00.000Z', 6, 2, 1, 'stuck_restart', '${T0}'),
      ('${VERIFIER_SLOT}', '${PROJECT}', '${WG_FAST}', 201, 'verifier', NULL, NULL, 'stopped', 'stopped', '${T0}', '2026-12-02T00:00:00.000Z', 6, 2, 0, 'initial', '${T0}');
    INSERT INTO hub_retiring_role_instances (role_instance_id, agent_id, terminal_id, role_slot_key, work_group_id, stop_reason, stop_completed, created_at, updated_at) VALUES
      ('ri:upg266old', 'm1:upgw0', 'm1:upgw0', '${WORKER_SLOT}', '${WG_FAST}', 'stuck_restart', 0, '${T0}', '${T0}');
    INSERT INTO hub_inbox_messages (message_id, lock_key, role_slot_key, project_id, work_group_id, issue_number, target_role, rule_id, trigger_event, prompt_template_key, payload_json, status, created_at) VALUES
      ('msg:upg266-1', 'wr:st-ci-failed|st:${WG_FAST}:201|7:aaaa111', '${WORKER_SLOT}', '${PROJECT}', '${WG_FAST}', 201, 'worker', 'wr:st-ci-failed', 'ci_failed', 'wake_worker_fix_ci', '{}', 'pending', '${T0}'),
      ('msg:upg266-2', 'wr:st-verify-rejected|st:${WG_FAST}:201|7:aaaa111', '${WORKER_SLOT}', '${PROJECT}', '${WG_FAST}', 201, 'worker', 'wr:st-verify-rejected', 'verification_rejected', 'wake_worker_rework', '{}', 'parked', '${T0}');
    INSERT INTO hub_alarms (alarm_key, layer, project_id, work_group_id, issue_number, role_slot_key, armed_at, due_at, duration_ms, state, fired_at, updated_at) VALUES
      ('alarm:upg266-1', 'work_group', '${PROJECT}', '${WG_FAST}', 201, '${WORKER_SLOT}', '${T0}', '2026-12-01T00:30:00.000Z', 1800000, 'fired', '2026-12-01T00:30:00.000Z', '${T0}');
    INSERT INTO hub_alerts (alert_id, kind, severity, project_id, work_group_id, issue_number, agent_id, payload_json, created_at) VALUES
      ('al:upg266-1', 'circuit_breaker_tripped', 'critical', '${PROJECT}', '${WG_FULL}', NULL, NULL, '{"reason":"rework_limit","count":3,"limit":2}', '${T0}');
    INSERT INTO hub_events (event_id, queue_key, layer, trigger_event, project_id, work_group_id, issue_number, subject_key, payload_json, status, created_at) VALUES
      ('ev:upg266-1', 'wg:${WG_FAST}', 'sub_task', 'ci_failed', '${PROJECT}', '${WG_FAST}', 201, '7:aaaa111', '{"headSha":"aaaa111"}', 'processed', '${T0}'),
      ('ev:upg266-2', 'wg:${WG_FULL}', 'work_group', 'plan_submitted', '${PROJECT}', '${WG_FULL}', 902, 'p:1', '{"summary":"free text kept as is"}', 'pending', '${T0}');
    INSERT INTO hub_counter_groups (scope_key, group_key, trigger_count, updated_at) VALUES
      ('st:${WG_FAST}:201', 'fast_track_rework', 1, '${T0}');
  `);
}

it("#266 通用② 用主干现有迁移造的旧库放样例行，升级到本单迁移后已有行数和关键字段不变，状态列认新状态", () => {
  const mainLast = SQLITE_MIGRATIONS.find((m) => m.name === MAIN_LAST_MIGRATION_NAME);
  expect(mainLast, `迁移清单里应有主干最后一条 ${MAIN_LAST_MIGRATION_NAME}`).toBeDefined();
  const mainLastVersion = mainLast?.version ?? 0;
  const thisTicketLastVersion = mainLastVersion + 1;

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
  const result = runSqliteMigrations({
    db: upgraded, dbFile, backupsDir, migrations: SQLITE_MIGRATIONS.filter((m) => m.version <= thisTicketLastVersion),
  });
  expect(result.fromVersion).toBe(mainLastVersion);
  expect(readKeyRows(upgraded), "升级后已有行数和关键字段不变").toEqual(before);

  // 状态列（若加了约束）要认新状态。
  upgraded.exec(`
    INSERT INTO hub_work_groups (work_group_id, project_id, issue_number, track, state, updated_at) VALUES
      ('m1:wgupgnew1', '${PROJECT}', 3001, 'fast_track', 'escalated', '${T0}'),
      ('m1:wgupgnew2', '${PROJECT}', 3002, 'full', 'stopped_for_owner', '${T0}');
    INSERT INTO hub_sub_tasks (work_group_id, issue_number, project_id, state, updated_at) VALUES
      ('m1:wgupgnew1', 1, '${PROJECT}', 'awaiting_owner_merge_approval', '${T0}'),
      ('m1:wgupgnew1', 2, '${PROJECT}', 'merging', '${T0}'),
      ('m1:wgupgnew1', 3, '${PROJECT}', 'escalated_to_full_track', '${T0}'),
      ('m1:wgupgnew2', 1, '${PROJECT}', 'stopped_for_owner', '${T0}');
  `);
  upgraded.exec("DELETE FROM hub_sub_tasks WHERE work_group_id IN ('m1:wgupgnew1', 'm1:wgupgnew2')");
  upgraded.exec("DELETE FROM hub_work_groups WHERE work_group_id IN ('m1:wgupgnew1', 'm1:wgupgnew2')");
  expect(readKeyRows(upgraded), "写删新状态行之后，已有行仍不变").toEqual(before);
  upgraded.close();
});
