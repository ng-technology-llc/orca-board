/**
 * Frozen historical DDL constants for removed hub, role-runtime, isolation,
 * and front-gate migrations (v4, v5, v6, v8, v9, v11, v12, v13, v14).
 * Append-only migration history: do not edit.
 */

export const MIGRATION_V4_HUB_SQL = `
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

  CREATE TABLE hub_known_facts (
    scope_key TEXT NOT NULL,
    fact_category TEXT NOT NULL,
    fact_event TEXT NOT NULL,
    subject_key TEXT NOT NULL,
    project_id TEXT NOT NULL,
    work_group_id TEXT,
    issue_number INTEGER,
    payload_json TEXT NOT NULL,
    observed_at TEXT NOT NULL,
    PRIMARY KEY (scope_key, fact_category)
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
  ) STRICT;

  CREATE TABLE hub_sub_tasks (
    work_group_id TEXT NOT NULL,
    issue_number INTEGER NOT NULL,
    project_id TEXT NOT NULL,
    state TEXT NOT NULL,
    pre_halt_state TEXT,
    pr_number INTEGER,
    head_sha TEXT,
    halted_reason TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (work_group_id, issue_number)
  ) STRICT;

  CREATE TABLE hub_liaisons (
    project_id TEXT PRIMARY KEY,
    state TEXT NOT NULL,
    pre_halt_state TEXT,
    queue_halted INTEGER NOT NULL DEFAULT 0,
    halted_reason TEXT,
    updated_at TEXT NOT NULL
  ) STRICT;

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
  ) STRICT;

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
  ) STRICT;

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

  CREATE INDEX idx_hub_events_queue_status ON hub_events(queue_key, status, event_seq);
  CREATE INDEX idx_hub_events_status_seq ON hub_events(status, event_seq);
  CREATE INDEX idx_hub_known_facts_scope ON hub_known_facts(scope_key, observed_at);
  CREATE INDEX idx_hub_inbox_slot_status ON hub_inbox_messages(role_slot_key, status, created_at);
  CREATE INDEX idx_hub_inbox_wake_id ON hub_inbox_messages(wake_id);
  CREATE INDEX idx_hub_roles_agent_id ON hub_roles(agent_id);
  CREATE INDEX idx_hub_roles_desired_confirmed ON hub_roles(desired_state, confirmed_state);
  CREATE INDEX idx_hub_alarms_state_due ON hub_alarms(state, due_at);
  CREATE INDEX idx_hub_alarms_slot ON hub_alarms(role_slot_key);
  CREATE INDEX idx_hub_alerts_project_resolved ON hub_alerts(project_id, resolved_at, created_at);
`;

export const MIGRATION_V5_HUB_INBOX_DROP_AUDIT_SQL = `
  ALTER TABLE hub_inbox_messages ADD COLUMN drop_reason TEXT;
  ALTER TABLE hub_inbox_messages ADD COLUMN dropped_at TEXT;
  ALTER TABLE hub_inbox_messages ADD COLUMN entity_state_epoch INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE hub_work_groups ADD COLUMN state_epoch INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE hub_sub_tasks ADD COLUMN state_epoch INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE hub_liaisons ADD COLUMN state_epoch INTEGER NOT NULL DEFAULT 1;
`;

export const MIGRATION_V9_TASK_ACCOUNTING_SQL = `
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
`;

export const MIGRATION_V11_ROLE_SLOT_GENERATIONS_SQL = `
  ALTER TABLE hub_roles ADD COLUMN instance_generation INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE hub_roles ADD COLUMN spawn_reason TEXT NOT NULL DEFAULT 'initial';
  ALTER TABLE hub_roles ADD COLUMN allow_unisolated_fallback INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE hub_roles ADD COLUMN waiting_since TEXT;
  ALTER TABLE hub_roles ADD COLUMN wait_warned_at TEXT;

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

  CREATE INDEX idx_hub_retiring_slot_pending
    ON hub_retiring_role_instances(role_slot_key, stop_completed);
  CREATE INDEX idx_hub_retiring_retry
    ON hub_retiring_role_instances(stop_completed, next_retry_at);
`;

export const MIGRATION_V13_HUB_RULE_TRACKS_SQL = `
  ALTER TABLE hub_sub_tasks ADD COLUMN desired_action TEXT;
`;

export const MIGRATION_V13_HUB_COUNTER_GROUPS_SQL = `
  CREATE TABLE hub_counter_groups (
    scope_key TEXT NOT NULL,
    group_key TEXT NOT NULL,
    trigger_count INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (scope_key, group_key)
  ) STRICT;
`;

export const MIGRATION_V14_HUB_SCOPE_LOCKS_SQL = `
  CREATE TABLE hub_scope_locks (
    work_group_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    allowed_paths_json TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('held', 'queued')),
    queue_seq INTEGER NOT NULL,
    requested_at TEXT NOT NULL,
    acquired_at TEXT
  ) STRICT;

  CREATE INDEX idx_hub_scope_locks_project_status_seq
    ON hub_scope_locks(project_id, status, queue_seq);
`;

export const MIGRATION_V5_FRONT_GATE_SQL = `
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

  CREATE INDEX idx_fg_blocked_status_time
    ON front_gate_blocked(status, created_at DESC);
  CREATE INDEX idx_fg_blocked_approval_lookup
    ON front_gate_blocked(channel, action, actor_scope, content_fingerprint, status);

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

  CREATE INDEX idx_fg_audit_time ON front_gate_audit_log(created_at DESC);

  CREATE TABLE front_gate_project_repos (
    project_id TEXT PRIMARY KEY,
    github_repo TEXT NOT NULL,
    remote_url TEXT NOT NULL,
    updated_at TEXT NOT NULL
  ) STRICT;
`;

export const MIGRATION_V8_ISOLATION_STATUS_SQL = `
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
`;

export const MIGRATION_V12_FRONT_GATE_PUSHED_COMMITS_SQL = `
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

  CREATE INDEX idx_fg_pushed_commits_repo_sha
    ON front_gate_pushed_commits(github_repo, commit_sha);
`;
