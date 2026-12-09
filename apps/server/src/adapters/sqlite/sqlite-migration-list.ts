import type { DatabaseSync } from "node:sqlite";
import { applyMigrationV12FrontGatePushedCommits } from "../front-gate/sqlite-front-gate-pushed-commits.ts";
import { MIGRATION_V15_FAST_LANE_TABLES_SQL } from "./sqlite-fast-lane-repo.ts";
import { MIGRATION_V13_HUB_COUNTER_GROUPS_SQL } from "./sqlite-hub-counters-repo.ts";
import { MIGRATION_V14_HUB_SCOPE_LOCKS_SQL } from "./sqlite-hub-scope-locks-repo.ts";
import {
  MIGRATION_V13_HUB_RULE_TRACKS_SQL,
  MIGRATION_V15_HUB_STATE_FAST_LANE_SQL,
} from "./sqlite-hub-state-migrations.ts";
import {
  MIGRATION_V11_ROLE_SLOT_GENERATIONS_SQL,
  MIGRATION_V15_RETIRING_TRANSCRIPT_SQL,
} from "./sqlite-role-slot-retiring.ts";
import { MIGRATION_V9_TASK_ACCOUNTING_SQL } from "./sqlite-task-accounting.ts";

export interface SqliteMigration {
  readonly version: number;
  readonly name: string;
  readonly up: (db: DatabaseSync) => void;
}

const MIGRATION_V10_HUB_KNOWN_FACTS_COMMIT_SHA_SQL = `
  CREATE TABLE hub_known_facts_v10 (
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

  INSERT INTO hub_known_facts_v10 (
    scope_key, fact_category, commit_sha, fact_event, subject_key,
    project_id, work_group_id, issue_number, payload_json, observed_at
  )
  SELECT
    scope_key, fact_category, '', fact_event, subject_key,
    project_id, work_group_id, issue_number, payload_json, observed_at
  FROM hub_known_facts;

  DROP TABLE hub_known_facts;
  ALTER TABLE hub_known_facts_v10 RENAME TO hub_known_facts;
  CREATE INDEX idx_hub_known_facts_scope ON hub_known_facts(scope_key, observed_at);
`;

/**
 * Append-only migration registry for storage modules under `adapters/sqlite/`.
 * Kept unfrozen so callers and tests can register folder migrations before
 * `sqlite-migrations.ts` composes `SQLITE_MIGRATIONS`.
 */
export const SQLITE_FOLDER_MIGRATIONS: SqliteMigration[] = [
  {
    version: 9,
    name: "segment_7_task_accounting",
    up(db: DatabaseSync): void {
      db.exec(MIGRATION_V9_TASK_ACCOUNTING_SQL);
    },
  },
  {
    version: 10,
    name: "segment_7_hub_known_facts_commit_sha",
    up(db: DatabaseSync): void {
      db.exec(MIGRATION_V10_HUB_KNOWN_FACTS_COMMIT_SHA_SQL);
    },
  },
  {
    version: 11,
    name: "segment_7_role_slot_generations",
    up(db: DatabaseSync): void {
      db.exec(MIGRATION_V11_ROLE_SLOT_GENERATIONS_SQL);
    },
  },
  {
    version: 12,
    name: "segment_7_front_gate_pushed_commits",
    up: applyMigrationV12FrontGatePushedCommits,
  },
  {
    version: 13,
    name: "segment_7_hub_rule_tracks",
    up(db: DatabaseSync): void {
      db.exec(MIGRATION_V13_HUB_RULE_TRACKS_SQL);
      db.exec(MIGRATION_V13_HUB_COUNTER_GROUPS_SQL);
    },
  },
  {
    version: 14,
    name: "segment_7_fast_lane_states_and_scope_locks",
    up(db: DatabaseSync): void {
      db.exec(MIGRATION_V14_HUB_SCOPE_LOCKS_SQL);
    },
  },
  {
    version: 15,
    name: "segment_7_fast_lane_wiring",
    up(db: DatabaseSync): void {
      db.exec(MIGRATION_V15_HUB_STATE_FAST_LANE_SQL);
      db.exec(MIGRATION_V15_RETIRING_TRANSCRIPT_SQL);
      db.exec(MIGRATION_V15_FAST_LANE_TABLES_SQL);
    },
  },
];
