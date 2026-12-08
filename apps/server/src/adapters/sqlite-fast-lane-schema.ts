export const MIGRATION_V8_FAST_LANE_SQL = `
  CREATE TABLE front_gate_pushed_commits (
    project_id TEXT NOT NULL,
    commit_sha TEXT NOT NULL,
    branch TEXT NOT NULL,
    all_noreply INTEGER NOT NULL,
    approved_block_id TEXT,
    pushed_at TEXT NOT NULL,
    PRIMARY KEY (project_id, commit_sha)
  ) STRICT;

  CREATE INDEX idx_fg_pushed_commits_time ON front_gate_pushed_commits(pushed_at DESC);

  CREATE TABLE hub_work_group_specs (
    work_group_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    issue_number INTEGER NOT NULL,
    title TEXT NOT NULL,
    goal TEXT NOT NULL,
    non_goals TEXT NOT NULL,
    verification_criteria TEXT NOT NULL,
    allowed_paths_json TEXT NOT NULL,
    is_bug_fix INTEGER NOT NULL DEFAULT 0,
    token_budget_limit INTEGER NOT NULL,
    allow_unisolated_fallback INTEGER NOT NULL DEFAULT 0,
    escalated_from_fast_track INTEGER NOT NULL DEFAULT 0,
    escalation_reason TEXT,
    scope_locked INTEGER NOT NULL DEFAULT 0,
    scope_revision INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  ) STRICT;

  CREATE INDEX idx_hub_wg_specs_project ON hub_work_group_specs(project_id, scope_locked);

  CREATE TABLE hub_acceptance_manifests (
    work_group_id TEXT NOT NULL,
    issue_number INTEGER NOT NULL,
    commit_sha TEXT NOT NULL,
    test_files_json TEXT NOT NULL,
    sealed_by_role_instance_id TEXT,
    sealed_at TEXT NOT NULL,
    PRIMARY KEY (work_group_id, issue_number)
  ) STRICT;

  CREATE TABLE hub_role_reports (
    report_id TEXT PRIMARY KEY,
    work_group_id TEXT NOT NULL,
    issue_number INTEGER NOT NULL,
    kind TEXT NOT NULL,
    submitted_by_role TEXT NOT NULL,
    submitted_by_role_instance_id TEXT,
    payload_json TEXT NOT NULL,
    recorded_at TEXT NOT NULL
  ) STRICT;

  CREATE INDEX idx_hub_role_reports_wg ON hub_role_reports(work_group_id, recorded_at ASC);

  CREATE TABLE hub_role_questions (
    question_id TEXT PRIMARY KEY,
    question_number INTEGER NOT NULL,
    project_id TEXT NOT NULL,
    work_group_id TEXT,
    issue_number INTEGER,
    asked_by_role TEXT NOT NULL,
    routed_by_liaison INTEGER NOT NULL DEFAULT 0,
    summary TEXT NOT NULL,
    details TEXT NOT NULL,
    options_json TEXT NOT NULL,
    status TEXT NOT NULL,
    answer_json TEXT,
    asked_at TEXT NOT NULL
  ) STRICT;

  CREATE INDEX idx_hub_role_questions_proj ON hub_role_questions(project_id, status, asked_at ASC);

  CREATE TABLE hub_merge_verifications (
    work_group_id TEXT NOT NULL,
    issue_number INTEGER NOT NULL,
    commit_sha TEXT,
    pr_number INTEGER,
    ci_passed INTEGER NOT NULL DEFAULT 0,
    acceptance_tests_intact INTEGER NOT NULL DEFAULT 0,
    acceptance_tests_executed_in_ci INTEGER NOT NULL DEFAULT 0,
    bug_repro_failed_on_base INTEGER,
    cross_provider_verified INTEGER NOT NULL DEFAULT 0,
    verifier_passed INTEGER NOT NULL DEFAULT 0,
    within_frozen_scope INTEGER NOT NULL DEFAULT 0,
    front_desk_passed INTEGER NOT NULL DEFAULT 0,
    preserve_author_noreply INTEGER NOT NULL DEFAULT 0,
    approval_status TEXT NOT NULL DEFAULT 'none',
    approved_commit_sha TEXT,
    merged_at TEXT,
    merge_commit_sha TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (work_group_id, issue_number)
  ) STRICT;

  CREATE TABLE hub_merge_policy (
    scope_key TEXT PRIMARY KEY,
    auto_merge_enabled INTEGER NOT NULL,
    updated_at TEXT NOT NULL
  ) STRICT;

  CREATE TABLE hub_step7_recovery (
    work_group_id TEXT NOT NULL,
    issue_number INTEGER NOT NULL,
    restart_attempted INTEGER NOT NULL DEFAULT 0,
    diagnostician_invoked INTEGER NOT NULL DEFAULT 0,
    escalated_to_owner INTEGER NOT NULL DEFAULT 0,
    last_trigger_reason TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (work_group_id, issue_number)
  ) STRICT;

  CREATE TABLE hub_task_accounting (
    work_group_id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    issue_number INTEGER NOT NULL,
    track TEXT NOT NULL,
    outcome TEXT NOT NULL,
    started_at TEXT NOT NULL,
    completed_at TEXT,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    input_tokens INTEGER NOT NULL DEFAULT 0,
    cache_creation_tokens INTEGER NOT NULL DEFAULT 0,
    cache_read_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0,
    effective_tokens INTEGER NOT NULL DEFAULT 0,
    estimated_tokens INTEGER NOT NULL DEFAULT 0,
    budget_limit_tokens INTEGER NOT NULL,
    role_token_breakdown_json TEXT NOT NULL DEFAULT '[]',
    owner_intervention_count INTEGER NOT NULL DEFAULT 0,
    rework_rounds INTEGER NOT NULL DEFAULT 0,
    post_merge_issue_count INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  ) STRICT;

  CREATE INDEX idx_hub_task_accounting_proj ON hub_task_accounting(project_id, started_at DESC);

  CREATE TABLE hub_task_token_cursors (
    work_group_id TEXT NOT NULL,
    agent_id TEXT NOT NULL,
    role TEXT NOT NULL,
    byte_offset INTEGER NOT NULL DEFAULT 0,
    seen_message_ids_json TEXT NOT NULL DEFAULT '[]',
    last_raw_length INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (work_group_id, agent_id)
  ) STRICT;

  CREATE TABLE hub_task_interventions (
    intervention_id TEXT PRIMARY KEY,
    work_group_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    detail TEXT NOT NULL,
    recorded_at TEXT NOT NULL
  ) STRICT;

  CREATE INDEX idx_hub_task_interventions_wg ON hub_task_interventions(work_group_id, recorded_at ASC);

  CREATE TABLE hub_post_merge_issues (
    record_id TEXT PRIMARY KEY,
    work_group_id TEXT NOT NULL,
    linked_issue_number INTEGER,
    summary TEXT NOT NULL,
    recorded_at TEXT NOT NULL
  ) STRICT;

  CREATE INDEX idx_hub_post_merge_issues_wg ON hub_post_merge_issues(work_group_id, recorded_at ASC);
`;
