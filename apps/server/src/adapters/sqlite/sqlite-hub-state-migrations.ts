/**
 * Structural DDL migrations for the three hub state tables
 * (`hub_work_groups`, `hub_sub_tasks`, `hub_liaisons`).
 *
 * This module is the sole file under `adapters/sqlite/` permitted by
 * `orca/no-hub-state-sql-bypass` to mention hub state table names, and only
 * for static `MIGRATION_V<n>_<NAME>_SQL` DDL constants (ADR 0022).
 * Runtime reads and writes remain confined to `sqlite-hub-state-writer.ts`.
 */
export const MIGRATION_V13_HUB_RULE_TRACKS_SQL = `
  ALTER TABLE hub_sub_tasks ADD COLUMN desired_action TEXT;
`;

export const MIGRATION_V15_HUB_STATE_FAST_LANE_SQL = `
  ALTER TABLE hub_work_groups ADD COLUMN budget_limit_tokens INTEGER;
  ALTER TABLE hub_sub_tasks ADD COLUMN approved_commit_sha TEXT;
`;
