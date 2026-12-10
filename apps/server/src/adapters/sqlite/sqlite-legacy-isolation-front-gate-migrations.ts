/**
 * Frozen historical DDL constants for removed front-gate and isolation
 * migrations (v6, v8, v12). Append-only migration history: do not edit.
 */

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
