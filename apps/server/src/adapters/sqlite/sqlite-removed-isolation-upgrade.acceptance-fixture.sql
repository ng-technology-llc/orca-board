-- #343 验收夹具：主干 9c576d1 上的库，停在当时最高版本，全是假数据。由验收脚本从真库导出，勿手改（测试里核对校验和）。
PRAGMA user_version = 14;
BEGIN TRANSACTION;
CREATE TABLE machines (
          machine_code TEXT PRIMARY KEY,
          hc_machine_id TEXT NOT NULL,
          hc_session TEXT NOT NULL,
          last_hc_name TEXT NOT NULL,
          created_at TEXT NOT NULL,
          UNIQUE(hc_machine_id, hc_session)
        ) STRICT;
INSERT INTO "machines" ("machine_code", "hc_machine_id", "hc_session", "last_hc_name", "created_at") VALUES ('m2', 'hc-fixture-m2', 'fixture-session', 'fixture-box', '2026-12-08T09:00:00.000Z');
CREATE TABLE agent_records (
          agent_id TEXT PRIMARY KEY,
          terminal_id TEXT NOT NULL,
          machine_code TEXT NOT NULL,
          provider TEXT NOT NULL,
          read_up_to_turn INTEGER NOT NULL DEFAULT 0,
          crashed_at TEXT,
          crash_expires_at TEXT,
          last_project_id TEXT,
          last_project_kind TEXT,
          last_project_name TEXT,
          last_name TEXT,
          updated_at TEXT NOT NULL
        ) STRICT;
INSERT INTO "agent_records" ("agent_id", "terminal_id", "machine_code", "provider", "read_up_to_turn", "crashed_at", "crash_expires_at", "last_project_id", "last_project_kind", "last_project_name", "last_name", "updated_at") VALUES ('m1:t1', 'm1:t1', 'm1', 'claude_code', 3, NULL, NULL, 'local:m1:442c3a674cf5a582fbb377a7', 'local', 'alpha', 'worker-a', '2026-12-08T09:01:00.000Z');
INSERT INTO "agent_records" ("agent_id", "terminal_id", "machine_code", "provider", "read_up_to_turn", "crashed_at", "crash_expires_at", "last_project_id", "last_project_kind", "last_project_name", "last_name", "updated_at") VALUES ('m2:t2', 'm2:t2', 'm2', 'agy', 1, '2026-12-08T09:02:00.000Z', '2026-12-09T09:00:00.000Z', 'repo:aaaaaaaaaaaaaaaaaaaaaaaa', 'remote_repo', 'acme/beta', 'worker-b', '2026-12-08T09:02:00.000Z');
CREATE TABLE credentials (
          token_hash TEXT PRIMARY KEY,
          identity_kind TEXT NOT NULL,
          identity_json TEXT NOT NULL,
          created_at TEXT NOT NULL,
          expires_at TEXT,
          revoked_at TEXT
        , origin TEXT NOT NULL DEFAULT 'owner_cli_file', bound_agent_id TEXT, is_worker_role INTEGER NOT NULL DEFAULT 0) STRICT;
INSERT INTO "credentials" ("token_hash", "identity_kind", "identity_json", "created_at", "expires_at", "revoked_at", "origin", "bound_agent_id", "is_worker_role") VALUES ('0000000000000000000000000000000000000000000000000000000000000000', 'standalone_agent', '{"kind":"standalone_agent","machineCode":"m1","agentId":"m1:t1"}', '2026-12-08T09:04:00.000Z', '2027-01-07T09:00:00.000Z', NULL, 'restricted_hook', 'm1:t1', 0);
CREATE TABLE one_time_codes (
          code_hash TEXT PRIMARY KEY,
          created_at TEXT NOT NULL,
          expires_at TEXT NOT NULL,
          consumed_at TEXT
        ) STRICT;
CREATE TABLE board_events (
          seq INTEGER PRIMARY KEY AUTOINCREMENT,
          kind TEXT NOT NULL,
          server_time TEXT NOT NULL,
          payload_json TEXT NOT NULL
        ) STRICT;
INSERT INTO "board_events" ("seq", "kind", "server_time", "payload_json") VALUES (1, 'agent_upserted', '2026-12-08T09:11:00.000Z', '{"kind":"agent_upserted","serverTime":"2026-12-08T09:11:00.000Z","project":{"kind":"local","id":"local:m1:442c3a674cf5a582fbb377a7","machineCode":"m1","name":"alpha"},"agent":{"id":"m1:t3","terminalId":"m1:t3","machineCode":"m1","machineLabel":null,"projectId":"local:m1:442c3a674cf5a582fbb377a7","name":"plain-agent","provider":"claude_code","statusSince":"2026-12-08T09:10:00.000Z","activity":null,"turnSeq":2,"status":"idle","waitingKind":null}}');
INSERT INTO "board_events" ("seq", "kind", "server_time", "payload_json") VALUES (2, 'agent_upserted', '2026-12-08T09:12:00.000Z', '{"kind":"agent_upserted","serverTime":"2026-12-08T09:12:00.000Z","project":{"kind":"local","id":"local:m1:442c3a674cf5a582fbb377a7","machineCode":"m1","name":"alpha"},"agent":{"id":"m1:t1","terminalId":"m1:t1","machineCode":"m1","machineLabel":null,"projectId":"local:m1:442c3a674cf5a582fbb377a7","name":"worker-a","provider":"claude_code","statusSince":"2026-12-08T09:10:00.000Z","activity":null,"turnSeq":2,"status":"working","waitingKind":null,"isolationMode":"owner_account_manual"}}');
INSERT INTO "board_events" ("seq", "kind", "server_time", "payload_json") VALUES (3, 'isolation_changed', '2026-12-08T09:13:00.000Z', '{"kind":"isolation_changed","serverTime":"2026-12-08T09:13:00.000Z","status":{"serverTime":"2026-12-08T09:13:00.000Z","state":"unisolated_not_configured","aiAccountInstalled":false,"selfCheckPassed":false,"bannerRed":true,"machineCode":null,"machineLabel":null,"checkedAt":null,"failedCheckName":null,"checks":[]}}');
INSERT INTO "board_events" ("seq", "kind", "server_time", "payload_json") VALUES (4, 'agent_upserted', '2026-12-08T09:14:00.000Z', '{"kind":"agent_upserted","serverTime":"2026-12-08T09:14:00.000Z","project":{"kind":"remote_repo","id":"repo:aaaaaaaaaaaaaaaaaaaaaaaa","machineCode":null,"name":"acme/beta"},"agent":{"id":"m2:t2","terminalId":"m2:t2","machineCode":"m2","machineLabel":"fixture-box","projectId":"repo:aaaaaaaaaaaaaaaaaaaaaaaa","name":"worker-b","provider":"agy","statusSince":"2026-12-08T09:10:00.000Z","activity":null,"turnSeq":2,"status":"new_reply","waitingKind":null,"isolationMode":"ai_account"}}');
INSERT INTO "board_events" ("seq", "kind", "server_time", "payload_json") VALUES (5, 'terminal_upserted', '2026-12-08T09:15:00.000Z', '{"kind":"terminal_upserted","serverTime":"2026-12-08T09:15:00.000Z","project":{"kind":"local","id":"local:m1:442c3a674cf5a582fbb377a7","machineCode":"m1","name":"alpha"},"terminal":{"id":"m1:t4","machineCode":"m1","machineLabel":null,"projectId":"local:m1:442c3a674cf5a582fbb377a7","name":"shell-1","title":null,"command":"bash","startedAt":"2026-12-08T09:15:00.000Z"}}');
INSERT INTO "board_events" ("seq", "kind", "server_time", "payload_json") VALUES (6, 'isolation_changed', '2026-12-08T09:16:00.000Z', '{"kind":"isolation_changed","serverTime":"2026-12-08T09:16:00.000Z","status":{"serverTime":"2026-12-08T09:16:00.000Z","state":"unisolated_check_failed","aiAccountInstalled":true,"selfCheckPassed":false,"bannerRed":true,"machineCode":"m2","machineLabel":"fixture-box","checkedAt":"2026-12-08T09:16:00.000Z","failedCheckName":"owner_loopback_port_blocked","checks":[{"name":"owner_loopback_port_blocked","status":"fail","code":"probe_exec_failed"}]}}');
INSERT INTO "board_events" ("seq", "kind", "server_time", "payload_json") VALUES (7, 'agent_upserted', '2026-12-08T09:17:00.000Z', '{"kind":"agent_upserted","serverTime":"2026-12-08T09:17:00.000Z","project":{"kind":"local","id":"local:m1:442c3a674cf5a582fbb377a7","machineCode":"m1","name":"alpha"},"agent":{"id":"m1:t5","terminalId":"m1:t5","machineCode":"m1","machineLabel":null,"projectId":"local:m1:442c3a674cf5a582fbb377a7","name":"worker-c","provider":"agy","statusSince":"2026-12-08T09:10:00.000Z","activity":null,"turnSeq":2,"status":"idle","waitingKind":null,"isolationMode":"owner_account_degraded"}}');
INSERT INTO "board_events" ("seq", "kind", "server_time", "payload_json") VALUES (8, 'agent_removed', '2026-12-08T09:18:00.000Z', '{"kind":"agent_removed","serverTime":"2026-12-08T09:18:00.000Z","agentId":"m1:t3","projectId":"local:m1:442c3a674cf5a582fbb377a7"}');
INSERT INTO "board_events" ("seq", "kind", "server_time", "payload_json") VALUES (9, 'terminal_removed', '2026-12-08T09:19:00.000Z', '{"kind":"terminal_removed","serverTime":"2026-12-08T09:19:00.000Z","terminalId":"m1:t4","projectId":"local:m1:442c3a674cf5a582fbb377a7"}');
CREATE TABLE conversation_sessions (
          agent_id TEXT NOT NULL,
          session_id TEXT NOT NULL,
          session_order INTEGER NOT NULL,
          provider TEXT NOT NULL,
          file_path TEXT,
          full_file_path TEXT,
          started_at TEXT NOT NULL,
          last_activity_at TEXT NOT NULL,
          title TEXT,
          is_current INTEGER NOT NULL DEFAULT 0,
          PRIMARY KEY (agent_id, session_id)
        ) STRICT;
INSERT INTO "conversation_sessions" ("agent_id", "session_id", "session_order", "provider", "file_path", "full_file_path", "started_at", "last_activity_at", "title", "is_current") VALUES ('m1:t1', 'sess-fixture-1', 1, 'claude_code', '/srv/fixture/sessions/sess-fixture-1.jsonl', NULL, '2026-12-08T09:03:00.000Z', '2026-12-08T09:03:00.000Z', 'fixture session', 1);
CREATE TABLE staged_hook_assets (
          agent_id TEXT PRIMARY KEY,
          location TEXT NOT NULL,
          machine_name TEXT,
          dir_path TEXT NOT NULL,
          created_at TEXT NOT NULL
        ) STRICT;
INSERT INTO "staged_hook_assets" ("agent_id", "location", "machine_name", "dir_path", "created_at") VALUES ('m1:t1', 'local', NULL, '/srv/fixture/hooks/m1-t1', '2026-12-08T09:05:00.000Z');
CREATE TABLE hub_events (
    event_seq INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id TEXT NOT NULL UNIQUE,
    source_key TEXT UNIQUE,
    queue_key TEXT NOT NULL,
    layer TEXT NOT NULL,
    trigger_event TEXT NOT NULL,
    project_id TEXT NOT NULL,
    work_group_id TEXT,
    issue_number INTEGER,
    subject_key TEXT,
    payload_json TEXT NOT NULL,
    status TEXT NOT NULL,
    error_code TEXT,
    created_at TEXT NOT NULL,
    processed_at TEXT
  ) STRICT;
CREATE TABLE hub_terminal_watermarks (
    agent_id TEXT PRIMARY KEY,
    terminal_id TEXT,
    status TEXT NOT NULL,
    busy INTEGER NOT NULL,
    alive INTEGER NOT NULL,
    last_seq INTEGER NOT NULL,
    last_turn INTEGER NOT NULL,
    status_changed_at_ms INTEGER,
    processed_seq INTEGER NOT NULL DEFAULT -1,
    processed_turn INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  ) STRICT;
CREATE TABLE hub_work_groups (
    work_group_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    issue_number INTEGER NOT NULL,
    track TEXT NOT NULL,
    state TEXT NOT NULL,
    pre_halt_state TEXT,
    queue_halted INTEGER NOT NULL DEFAULT 0,
    halted_reason TEXT,
    archived_at TEXT,
    updated_at TEXT NOT NULL
  , state_epoch INTEGER NOT NULL DEFAULT 1) STRICT;
CREATE TABLE hub_sub_tasks (
    work_group_id TEXT NOT NULL,
    issue_number INTEGER NOT NULL,
    project_id TEXT NOT NULL,
    state TEXT NOT NULL,
    pre_halt_state TEXT,
    pr_number INTEGER,
    head_sha TEXT,
    halted_reason TEXT,
    updated_at TEXT NOT NULL, state_epoch INTEGER NOT NULL DEFAULT 1, desired_action TEXT,
    PRIMARY KEY (work_group_id, issue_number)
  ) STRICT;
CREATE TABLE hub_liaisons (
    project_id TEXT PRIMARY KEY,
    state TEXT NOT NULL,
    pre_halt_state TEXT,
    queue_halted INTEGER NOT NULL DEFAULT 0,
    halted_reason TEXT,
    updated_at TEXT NOT NULL
  , state_epoch INTEGER NOT NULL DEFAULT 1) STRICT;
CREATE TABLE hub_rule_counters (
    scope_key TEXT NOT NULL,
    rule_id TEXT NOT NULL,
    trigger_count INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (scope_key, rule_id)
  ) STRICT;
CREATE TABLE hub_wake_locks (
    lock_key TEXT PRIMARY KEY,
    rule_id TEXT NOT NULL,
    scope_key TEXT NOT NULL,
    subject_key TEXT NOT NULL,
    role_slot_key TEXT NOT NULL,
    created_at TEXT NOT NULL
  ) STRICT;
CREATE TABLE hub_inbox_messages (
    message_id TEXT PRIMARY KEY,
    lock_key TEXT NOT NULL UNIQUE,
    role_slot_key TEXT NOT NULL,
    project_id TEXT NOT NULL,
    work_group_id TEXT,
    issue_number INTEGER,
    target_role TEXT NOT NULL,
    rule_id TEXT NOT NULL,
    trigger_event TEXT NOT NULL,
    prompt_template_key TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    status TEXT NOT NULL,
    wake_id TEXT,
    target_agent_id TEXT,
    created_at TEXT NOT NULL,
    delivered_at TEXT
  , drop_reason TEXT, dropped_at TEXT, entity_state_epoch INTEGER NOT NULL DEFAULT 1) STRICT;
CREATE TABLE hub_roles (
    role_slot_key TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    work_group_id TEXT,
    issue_number INTEGER,
    role TEXT NOT NULL,
    agent_id TEXT,
    terminal_id TEXT,
    desired_state TEXT NOT NULL,
    confirmed_state TEXT NOT NULL,
    started_at TEXT NOT NULL,
    timeout_at TEXT NOT NULL,
    wake_count INTEGER NOT NULL DEFAULT 0,
    max_wake_count INTEGER NOT NULL,
    bypass_turn_count INTEGER NOT NULL DEFAULT 0,
    max_bypass_turn_count INTEGER NOT NULL,
    last_observed_turn INTEGER NOT NULL DEFAULT 0,
    expected_hub_turns INTEGER NOT NULL DEFAULT 0,
    active_hub_turn INTEGER NOT NULL DEFAULT 0,
    tripped_reason TEXT,
    tripped_at TEXT,
    action_retry_count INTEGER NOT NULL DEFAULT 0,
    next_action_retry_at TEXT,
    updated_at TEXT NOT NULL
  , instance_generation INTEGER NOT NULL DEFAULT 0, spawn_reason TEXT NOT NULL DEFAULT 'initial', allow_unisolated_fallback INTEGER NOT NULL DEFAULT 0, waiting_since TEXT, wait_warned_at TEXT) STRICT;
CREATE TABLE hub_alarms (
    alarm_key TEXT PRIMARY KEY,
    layer TEXT NOT NULL DEFAULT 'work_group',
    project_id TEXT NOT NULL,
    work_group_id TEXT,
    issue_number INTEGER,
    role_slot_key TEXT NOT NULL,
    armed_at TEXT NOT NULL,
    due_at TEXT NOT NULL,
    duration_ms INTEGER NOT NULL,
    state TEXT NOT NULL,
    generation INTEGER NOT NULL DEFAULT 1,
    baseline_status_changed_ms INTEGER,
    baseline_screen_digest TEXT,
    baseline_conversation_write_ms INTEGER,
    probe_retry_count INTEGER NOT NULL DEFAULT 0,
    next_probe_at TEXT,
    fired_at TEXT,
    updated_at TEXT NOT NULL
  ) STRICT;
CREATE TABLE hub_reconcile_meta (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    desired_round INTEGER NOT NULL DEFAULT 0,
    completed_round INTEGER NOT NULL DEFAULT 0,
    last_snapshot_seq INTEGER NOT NULL DEFAULT -1,
    updated_at TEXT NOT NULL
  ) STRICT;
CREATE TABLE hub_alerts (
    alert_id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    severity TEXT NOT NULL,
    project_id TEXT NOT NULL,
    work_group_id TEXT,
    issue_number INTEGER,
    agent_id TEXT,
    payload_json TEXT NOT NULL,
    created_at TEXT NOT NULL,
    resolved_at TEXT
  ) STRICT;
CREATE TABLE front_gate_blocked (
    id TEXT PRIMARY KEY,
    created_at TEXT NOT NULL,
    status TEXT NOT NULL,
    channel TEXT NOT NULL,
    action TEXT NOT NULL,
    project_id TEXT,
    actor_kind TEXT NOT NULL,
    actor_label TEXT NOT NULL,
    actor_scope TEXT NOT NULL,
    target_summary TEXT NOT NULL,
    content_fingerprint TEXT NOT NULL,
    allowable INTEGER NOT NULL,
    findings_json TEXT NOT NULL,
    approved_at TEXT,
    approved_by TEXT,
    consumed_at TEXT
  ) STRICT;
INSERT INTO "front_gate_blocked" ("id", "created_at", "status", "channel", "action", "project_id", "actor_kind", "actor_label", "actor_scope", "target_summary", "content_fingerprint", "allowable", "findings_json", "approved_at", "approved_by", "consumed_at") VALUES ('fgb:fixture000000000000001', '2026-12-08T09:07:00.000Z', 'pending', 'github_write', 'issue_comment', 'repo:aaaaaaaaaaaaaaaaaaaaaaaa', 'owner', 'owner', 'owner', 'acme/beta#7', '1111111111111111111111111111111111111111111111111111111111111111', 1, '[{"category":"private_word","location":"body:1","allowable":true}]', NULL, NULL, NULL);
CREATE TABLE front_gate_audit_log (
    id TEXT PRIMARY KEY,
    event_type TEXT NOT NULL,
    created_at TEXT NOT NULL,
    actor_kind TEXT NOT NULL,
    actor_label TEXT NOT NULL,
    project_id TEXT,
    channel TEXT NOT NULL,
    action TEXT NOT NULL,
    categories_json TEXT NOT NULL,
    locations_json TEXT NOT NULL,
    content_fingerprint TEXT NOT NULL,
    block_id TEXT,
    approved_by TEXT
  ) STRICT;
INSERT INTO "front_gate_audit_log" ("id", "event_type", "created_at", "actor_kind", "actor_label", "project_id", "channel", "action", "categories_json", "locations_json", "content_fingerprint", "block_id", "approved_by") VALUES ('fga_fixture000000000000001', 'blocked', '2026-12-08T09:07:00.000Z', 'owner', 'owner', 'repo:aaaaaaaaaaaaaaaaaaaaaaaa', 'github_write', 'issue_comment', '["private_word"]', '["body:1"]', '1111111111111111111111111111111111111111111111111111111111111111', 'fgb:fixture000000000000001', NULL);
CREATE TABLE front_gate_project_repos (
    project_id TEXT PRIMARY KEY,
    github_repo TEXT NOT NULL,
    remote_url TEXT NOT NULL,
    updated_at TEXT NOT NULL
  ) STRICT;
INSERT INTO "front_gate_project_repos" ("project_id", "github_repo", "remote_url", "updated_at") VALUES ('repo:aaaaaaaaaaaaaaaaaaaaaaaa', 'acme/beta', 'https://github.com/acme/beta.git', '2026-12-08T09:06:00.000Z');
CREATE TABLE hub_role_instances (
    role_instance_id TEXT PRIMARY KEY,
    role_slot_key TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    terminal_id TEXT NOT NULL,
    machine_code TEXT NOT NULL,
    isolation_mode TEXT NOT NULL,
    project_id TEXT NOT NULL,
    role TEXT NOT NULL,
    work_group_id TEXT,
    issue_number INTEGER,
    provider TEXT NOT NULL,
    configured_model TEXT NOT NULL,
    configured_model_raw TEXT NOT NULL,
    configured_effort TEXT,
    verified_model TEXT,
    model_verification_status TEXT NOT NULL,
    account_slot INTEGER,
    exhausted_slots_json TEXT NOT NULL DEFAULT '[]',
    single_provider_fallback INTEGER NOT NULL DEFAULT 0,
    lifecycle_state TEXT NOT NULL,
    wake_count INTEGER NOT NULL DEFAULT 0,
    max_wake_count INTEGER NOT NULL,
    bypass_turn_count INTEGER NOT NULL DEFAULT 0,
    max_bypass_turn_count INTEGER NOT NULL,
    started_at TEXT NOT NULL,
    stopped_at TEXT,
    working_dir TEXT,
    staged_location TEXT NOT NULL,
    staged_machine_name TEXT,
    staged_dir_path TEXT NOT NULL,
    log_file_path TEXT,
    stop_failure_file_path TEXT,
    updated_at TEXT NOT NULL
  ) STRICT;
CREATE TABLE hub_account_fallback_blacklist (
    scope_key TEXT NOT NULL,
    provider TEXT NOT NULL,
    account_slot INTEGER NOT NULL,
    expected_model TEXT NOT NULL,
    actual_model TEXT NOT NULL,
    blacklisted_at TEXT NOT NULL,
    PRIMARY KEY (scope_key, provider, account_slot)
  ) STRICT;
CREATE TABLE isolation_status (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    state TEXT NOT NULL,
    ai_account_installed INTEGER NOT NULL,
    self_check_passed INTEGER NOT NULL,
    banner_red INTEGER NOT NULL,
    machine_code TEXT,
    machine_label TEXT,
    checked_at TEXT,
    failed_check_name TEXT,
    checks_json TEXT NOT NULL,
    updated_at TEXT NOT NULL
  ) STRICT;
INSERT INTO "isolation_status" ("id", "state", "ai_account_installed", "self_check_passed", "banner_red", "machine_code", "machine_label", "checked_at", "failed_check_name", "checks_json", "updated_at") VALUES (1, 'unisolated_check_failed', 1, 0, 1, 'm2', 'fixture-box', '2026-12-08T09:08:00.000Z', 'owner_loopback_port_blocked', '[{"name":"owner_loopback_port_blocked","status":"fail","code":"probe_exec_failed"},{"name":"public_tmp_hygiene","status":"pass","code":"ok"}]', '2026-12-08T09:08:00.000Z');
CREATE TABLE hub_task_accounting (
    work_group_id TEXT PRIMARY KEY,
    owner_interventions INTEGER NOT NULL DEFAULT 0,
    elapsed_ms INTEGER NOT NULL DEFAULT 0,
    rework_rounds INTEGER NOT NULL DEFAULT 0,
    post_merge_issues INTEGER NOT NULL DEFAULT 0,
    transcript_unreadable_count INTEGER NOT NULL DEFAULT 0,
    usage_incomplete INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  ) STRICT;
CREATE TABLE hub_task_token_cursors (
    work_group_id TEXT NOT NULL,
    role_instance_id TEXT NOT NULL,
    byte_offset INTEGER NOT NULL DEFAULT 0,
    sync_needed INTEGER NOT NULL DEFAULT 0,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    cache_creation_input_tokens INTEGER NOT NULL DEFAULT 0,
    cache_read_input_tokens INTEGER NOT NULL DEFAULT 0,
    total_tokens INTEGER NOT NULL DEFAULT 0,
    seen_message_ids_json TEXT NOT NULL DEFAULT '[]',
    parse_error_count INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (work_group_id, role_instance_id)
  ) STRICT;
CREATE TABLE "hub_known_facts" (
    scope_key TEXT NOT NULL,
    fact_category TEXT NOT NULL,
    commit_sha TEXT NOT NULL DEFAULT '',
    fact_event TEXT NOT NULL,
    subject_key TEXT NOT NULL,
    project_id TEXT NOT NULL,
    work_group_id TEXT,
    issue_number INTEGER,
    payload_json TEXT NOT NULL,
    observed_at TEXT NOT NULL,
    PRIMARY KEY (scope_key, fact_category, commit_sha)
  ) STRICT;
CREATE TABLE hub_retiring_role_instances (
    role_instance_id TEXT PRIMARY KEY,
    agent_id TEXT,
    terminal_id TEXT,
    role_slot_key TEXT NOT NULL,
    work_group_id TEXT,
    stop_reason TEXT NOT NULL,
    stop_completed INTEGER NOT NULL DEFAULT 0,
    token_sync_done INTEGER NOT NULL DEFAULT 0,
    retry_count INTEGER NOT NULL DEFAULT 0,
    next_retry_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  ) STRICT;
CREATE TABLE front_gate_pushed_commits (
    project_id TEXT NOT NULL,
    github_repo TEXT NOT NULL,
    commit_sha TEXT NOT NULL,
    branch TEXT NOT NULL,
    all_noreply INTEGER NOT NULL CHECK (all_noreply IN (0, 1)),
    actor_kind TEXT NOT NULL,
    actor_label TEXT NOT NULL,
    approved_block_id TEXT,
    pushed_at TEXT NOT NULL,
    PRIMARY KEY (project_id, commit_sha)
  ) STRICT;
INSERT INTO "front_gate_pushed_commits" ("project_id", "github_repo", "commit_sha", "branch", "all_noreply", "actor_kind", "actor_label", "approved_block_id", "pushed_at") VALUES ('repo:aaaaaaaaaaaaaaaaaaaaaaaa', 'acme/beta', 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', 'feat/fixture', 1, 'owner', 'owner', NULL, '2026-12-08T09:09:00.000Z');
INSERT INTO "front_gate_pushed_commits" ("project_id", "github_repo", "commit_sha", "branch", "all_noreply", "actor_kind", "actor_label", "approved_block_id", "pushed_at") VALUES ('repo:aaaaaaaaaaaaaaaaaaaaaaaa', 'acme/beta', 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb', 'feat/fixture', 0, 'owner', 'owner', 'fgb:fixture000000000000001', '2026-12-08T09:09:00.000Z');
CREATE TABLE hub_counter_groups (
    scope_key TEXT NOT NULL,
    group_key TEXT NOT NULL,
    trigger_count INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (scope_key, group_key)
  ) STRICT;
CREATE TABLE hub_scope_locks (
    work_group_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    allowed_paths_json TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('held', 'queued')),
    queue_seq INTEGER NOT NULL,
    requested_at TEXT NOT NULL,
    acquired_at TEXT
  ) STRICT;
DELETE FROM sqlite_sequence;
INSERT INTO sqlite_sequence (name, seq) VALUES ('board_events', 9);
CREATE INDEX idx_board_events_time ON board_events(server_time);
CREATE INDEX idx_agent_records_crash_exp ON agent_records(crash_expires_at);
CREATE INDEX idx_conv_sessions_agent_order
          ON conversation_sessions(agent_id, session_order);
CREATE INDEX idx_credentials_bound_agent
          ON credentials(bound_agent_id);
CREATE INDEX idx_hub_events_queue_status ON hub_events(queue_key, status, event_seq);
CREATE INDEX idx_hub_events_status_seq ON hub_events(status, event_seq);
CREATE INDEX idx_hub_inbox_slot_status ON hub_inbox_messages(role_slot_key, status, created_at);
CREATE INDEX idx_hub_inbox_wake_id ON hub_inbox_messages(wake_id);
CREATE INDEX idx_hub_roles_agent_id ON hub_roles(agent_id);
CREATE INDEX idx_hub_roles_desired_confirmed ON hub_roles(desired_state, confirmed_state);
CREATE INDEX idx_hub_alarms_state_due ON hub_alarms(state, due_at);
CREATE INDEX idx_hub_alarms_slot ON hub_alarms(role_slot_key);
CREATE INDEX idx_hub_alerts_project_resolved ON hub_alerts(project_id, resolved_at, created_at);
CREATE INDEX idx_fg_blocked_status_time
    ON front_gate_blocked(status, created_at DESC);
CREATE INDEX idx_fg_blocked_approval_lookup
    ON front_gate_blocked(channel, action, actor_scope, content_fingerprint, status);
CREATE INDEX idx_fg_audit_time ON front_gate_audit_log(created_at DESC);
CREATE INDEX idx_hub_role_instances_agent ON hub_role_instances(agent_id);
CREATE INDEX idx_hub_role_instances_slot ON hub_role_instances(role_slot_key, lifecycle_state);
CREATE INDEX idx_hub_role_instances_project ON hub_role_instances(project_id, work_group_id, role, lifecycle_state);
CREATE INDEX idx_hub_acct_blacklist_provider ON hub_account_fallback_blacklist(provider, scope_key);
CREATE INDEX idx_hub_known_facts_scope ON hub_known_facts(scope_key, observed_at);
CREATE INDEX idx_hub_retiring_slot_pending
    ON hub_retiring_role_instances(role_slot_key, stop_completed);
CREATE INDEX idx_hub_retiring_retry
    ON hub_retiring_role_instances(stop_completed, next_retry_at);
CREATE INDEX idx_fg_pushed_commits_repo_sha
    ON front_gate_pushed_commits(github_repo, commit_sha);
CREATE INDEX idx_hub_scope_locks_project_status_seq
    ON hub_scope_locks(project_id, status, queue_seq);
COMMIT;
