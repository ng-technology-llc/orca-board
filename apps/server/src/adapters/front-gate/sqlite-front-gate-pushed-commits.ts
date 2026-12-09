import type { DatabaseSync } from "node:sqlite";
import {
  FrontGateBlockIdSchema,
  GitBranchNameSchema,
  GithubRepoSlugSchema,
  IdentityKindSchema,
  ProjectIdSchema,
  type GithubRepoSlug,
  type ProjectId,
} from "@orca-board/contract";
import { z } from "zod";
import type {
  FrontGatePushedCommitRecord,
  FrontGatePushedCommitsStoragePort,
} from "./outbound-types.ts";

const MIGRATION_V12_FRONT_GATE_PUSHED_COMMITS_SQL = `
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

export function applyMigrationV12FrontGatePushedCommits(db: DatabaseSync): void {
  db.exec(MIGRATION_V12_FRONT_GATE_PUSHED_COMMITS_SQL);
}

const PushedCommitRowSchema = z.object({
  project_id: ProjectIdSchema,
  github_repo: GithubRepoSlugSchema,
  commit_sha: z.string().min(1),
  branch: GitBranchNameSchema,
  all_noreply: z.number().int().min(0).max(1),
  actor_kind: IdentityKindSchema,
  actor_label: z.string(),
  approved_block_id: FrontGateBlockIdSchema.nullable(),
  pushed_at: z.string(),
});

const UPSERT_PUSHED_COMMIT_SQL = `
  INSERT INTO front_gate_pushed_commits (
    project_id, github_repo, commit_sha, branch, all_noreply,
    actor_kind, actor_label, approved_block_id, pushed_at
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(project_id, commit_sha) DO UPDATE SET
    github_repo = excluded.github_repo,
    branch = excluded.branch,
    all_noreply = excluded.all_noreply,
    actor_kind = excluded.actor_kind,
    actor_label = excluded.actor_label,
    approved_block_id = excluded.approved_block_id,
    pushed_at = excluded.pushed_at
`;
const SELECT_BY_PROJECT_SHA_SQL =
  "SELECT * FROM front_gate_pushed_commits WHERE project_id = ? AND commit_sha = ?";
const SELECT_BY_REPO_SHA_SQL =
  "SELECT * FROM front_gate_pushed_commits WHERE github_repo = ? AND commit_sha = ?";
const SAVEPOINT_BEGIN_SQL = "SAVEPOINT fg_pushed_commits_batch";
const SAVEPOINT_RELEASE_SQL = "RELEASE SAVEPOINT fg_pushed_commits_batch";
const SAVEPOINT_ROLLBACK_SQL = "ROLLBACK TO SAVEPOINT fg_pushed_commits_batch";

function mapPushedCommitRow(
  row: z.infer<typeof PushedCommitRowSchema>,
): FrontGatePushedCommitRecord {
  return {
    projectId: row.project_id,
    githubRepo: row.github_repo,
    commitSha: row.commit_sha,
    branch: row.branch,
    allNoreply: row.all_noreply === 1,
    actorKind: row.actor_kind,
    actorLabel: row.actor_label,
    approvedBlockId: row.approved_block_id,
    pushedAt: row.pushed_at,
  };
}

function normalizeUniqueShas(shas: readonly string[]): readonly string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const sha of shas) {
    const normalized = sha.trim().toLowerCase();
    if (normalized.length > 0 && !seen.has(normalized)) {
      seen.add(normalized);
      out.push(normalized);
    }
  }
  return out;
}

export class SqliteFrontGatePushedCommitsRepo
  implements FrontGatePushedCommitsStoragePort
{
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  recordPushedCommits(records: readonly FrontGatePushedCommitRecord[]): void {
    if (records.length === 0) return;
    const stmt = this.db.prepare(UPSERT_PUSHED_COMMIT_SQL);
    this.db.exec(SAVEPOINT_BEGIN_SQL);
    try {
      for (const rec of records) {
        stmt.run(
          rec.projectId,
          rec.githubRepo,
          rec.commitSha.trim().toLowerCase(),
          rec.branch,
          rec.allNoreply ? 1 : 0,
          rec.actorKind,
          rec.actorLabel,
          rec.approvedBlockId,
          rec.pushedAt,
        );
      }
      this.db.exec(SAVEPOINT_RELEASE_SQL);
    } catch (err: unknown) {
      this.db.exec(SAVEPOINT_ROLLBACK_SQL);
      this.db.exec(SAVEPOINT_RELEASE_SQL);
      throw err;
    }
  }

  listPushedCommitsByShas(params: {
    readonly projectId: ProjectId;
    readonly commitShas: readonly string[];
  }): readonly FrontGatePushedCommitRecord[] {
    const shas = normalizeUniqueShas(params.commitShas);
    if (shas.length === 0) return [];
    const stmt = this.db.prepare(SELECT_BY_PROJECT_SHA_SQL);
    const out: FrontGatePushedCommitRecord[] = [];
    for (const sha of shas) {
      const row = stmt.get(params.projectId, sha);
      if (row !== undefined) out.push(mapPushedCommitRow(PushedCommitRowSchema.parse(row)));
    }
    return out;
  }

  listPushedCommitsByRepoAndShas(params: {
    readonly githubRepo: GithubRepoSlug;
    readonly commitShas: readonly string[];
  }): readonly FrontGatePushedCommitRecord[] {
    const shas = normalizeUniqueShas(params.commitShas);
    if (shas.length === 0) return [];
    const stmt = this.db.prepare(SELECT_BY_REPO_SHA_SQL);
    const out: FrontGatePushedCommitRecord[] = [];
    for (const sha of shas) {
      const rows = stmt.all(params.githubRepo, sha);
      for (const row of rows) {
        out.push(mapPushedCommitRow(PushedCommitRowSchema.parse(row)));
      }
    }
    return out;
  }
}
