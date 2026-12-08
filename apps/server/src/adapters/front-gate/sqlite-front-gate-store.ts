import type { DatabaseSync } from "node:sqlite";
import {
  FrontGateBlockIdSchema,
  FrontGateBlockStatusSchema,
  FrontGateChannelSchema,
  FrontGateFindingCategorySchema,
  FrontGateFindingSchema,
  FrontGateFingerprintSchema,
  GithubRepoSlugSchema,
  IdentityKindSchema,
  ProjectIdSchema,
  parseJson,
  type FrontGateBlockId,
  type FrontGateBlockedItem,
  type FrontGateChannel,
  type FrontGateFingerprint,
  type GithubRepoSlug,
  type ProjectId,
} from "@orca-board/contract";
import { z } from "zod";
import type {
  FrontGateAuditEntry,
  FrontGateStoragePort,
  SaveBlockedItemInput,
} from "./outbound-types.ts";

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

const BlockedRowSchema = z.object({
  id: FrontGateBlockIdSchema,
  created_at: z.string(),
  status: FrontGateBlockStatusSchema,
  channel: FrontGateChannelSchema,
  action: z.string(),
  project_id: ProjectIdSchema.nullable(),
  actor_kind: IdentityKindSchema,
  actor_label: z.string(),
  actor_scope: z.string(),
  target_summary: z.string(),
  content_fingerprint: FrontGateFingerprintSchema,
  allowable: z.number().int().min(0).max(1),
  findings_json: z.string(),
  approved_at: z.string().nullable(),
  approved_by: z.literal("owner").nullable(),
  consumed_at: z.string().nullable(),
});

const FindingsArraySchema = z.array(FrontGateFindingSchema).min(1);
const CategoriesArraySchema = z.array(FrontGateFindingCategorySchema);
const StringArraySchema = z.array(z.string());

const AuditRowSchema = z.object({
  id: z.string(),
  event_type: z.enum(["blocked", "approved", "allowed_by_approval", "allowed_clean"]),
  created_at: z.string(),
  actor_kind: IdentityKindSchema,
  actor_label: z.string(),
  project_id: ProjectIdSchema.nullable(),
  channel: FrontGateChannelSchema,
  action: z.string(),
  categories_json: z.string(),
  locations_json: z.string(),
  content_fingerprint: FrontGateFingerprintSchema,
  block_id: FrontGateBlockIdSchema.nullable(),
  approved_by: z.literal("owner").nullable(),
});

const ProjectRepoRowSchema = z.object({
  project_id: ProjectIdSchema,
  github_repo: GithubRepoSlugSchema,
  remote_url: z.string().min(1),
});

const CountRowSchema = z.object({ cnt: z.number().int().nonnegative() });
const PushedCommitRowSchema = z.object({
  project_id: ProjectIdSchema,
  commit_sha: z.string().min(40),
  branch: z.string().min(1),
  all_noreply: z.number().int().min(0).max(1),
  approved_block_id: FrontGateBlockIdSchema.nullable(),
  pushed_at: z.string(),
});

function mapBlockedRow(row: z.infer<typeof BlockedRowSchema>): FrontGateBlockedItem {
  return {
    id: row.id, createdAt: row.created_at, status: row.status, channel: row.channel,
    action: row.action, projectId: row.project_id, actorKind: row.actor_kind,
    actorLabel: row.actor_label, targetSummary: row.target_summary,
    contentFingerprint: row.content_fingerprint, allowable: row.allowable === 1,
    findings: parseJson(row.findings_json, FindingsArraySchema),
    approvedAt: row.approved_at, approvedBy: row.approved_by, consumedAt: row.consumed_at,
  };
}

function mapAuditRow(row: z.infer<typeof AuditRowSchema>): FrontGateAuditEntry {
  return {
    id: row.id, eventType: row.event_type, createdAt: row.created_at,
    actorKind: row.actor_kind, actorLabel: row.actor_label, projectId: row.project_id,
    channel: row.channel, action: row.action,
    categories: parseJson(row.categories_json, CategoriesArraySchema),
    locations: parseJson(row.locations_json, StringArraySchema),
    contentFingerprint: row.content_fingerprint, blockId: row.block_id, approvedBy: row.approved_by,
  };
}

const INSERT_BLOCKED_SQL = `
  INSERT INTO front_gate_blocked (
    id, created_at, status, channel, action, project_id, actor_kind,
    actor_label, actor_scope, target_summary, content_fingerprint, allowable,
    findings_json, approved_at, approved_by, consumed_at
  ) VALUES (?, ?, 'pending', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL)
`;
const SELECT_BLOCKED_BY_ID_SQL = "SELECT * FROM front_gate_blocked WHERE id = ?";
const SELECT_BLOCKED_ALL_SQL = "SELECT * FROM front_gate_blocked ORDER BY created_at DESC, id DESC LIMIT ?";
const SELECT_BLOCKED_BY_STATUS_SQL = "SELECT * FROM front_gate_blocked WHERE status = ? ORDER BY created_at DESC, id DESC LIMIT ?";
const COUNT_PENDING_SQL = "SELECT COUNT(*) AS cnt FROM front_gate_blocked WHERE status = 'pending'";
const FIND_APPROVED_WITH_PROJECT_SQL = `
  SELECT * FROM front_gate_blocked
  WHERE channel = ? AND action = ? AND project_id = ? AND actor_scope = ?
    AND content_fingerprint = ? AND status = 'approved' AND allowable = 1
  ORDER BY approved_at DESC, id DESC LIMIT 20
`;
const FIND_APPROVED_NO_PROJECT_SQL = `
  SELECT * FROM front_gate_blocked
  WHERE channel = ? AND action = ? AND project_id IS NULL AND actor_scope = ?
    AND content_fingerprint = ? AND status = 'approved' AND allowable = 1
  ORDER BY approved_at DESC, id DESC LIMIT 20
`;
const UPDATE_APPROVE_SQL = `
  UPDATE front_gate_blocked
  SET status = 'approved', approved_at = ?, approved_by = 'owner'
  WHERE id = ? AND status = 'pending' AND allowable = 1
`;
const UPDATE_CONSUME_SQL = `
  UPDATE front_gate_blocked
  SET status = 'consumed', consumed_at = ?
  WHERE id = ? AND status = 'approved' AND allowable = 1
`;
const INSERT_AUDIT_SQL = `
  INSERT INTO front_gate_audit_log (
    id, event_type, created_at, actor_kind, actor_label, project_id,
    channel, action, categories_json, locations_json, content_fingerprint,
    block_id, approved_by
  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`;
const SELECT_AUDIT_SQL = "SELECT * FROM front_gate_audit_log ORDER BY created_at DESC, id DESC LIMIT ?";
const UPSERT_PROJECT_REPO_SQL = `
  INSERT INTO front_gate_project_repos (project_id, github_repo, remote_url, updated_at)
  VALUES (?, ?, ?, ?)
  ON CONFLICT(project_id) DO UPDATE SET
    github_repo = excluded.github_repo, remote_url = excluded.remote_url, updated_at = excluded.updated_at
`;
const SELECT_PROJECT_REPO_SQL = "SELECT project_id, github_repo, remote_url FROM front_gate_project_repos WHERE project_id = ?";
const UPSERT_PUSHED_COMMIT_SQL = `INSERT INTO front_gate_pushed_commits (project_id, commit_sha, branch, all_noreply, approved_block_id, pushed_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(project_id, commit_sha) DO UPDATE SET branch = excluded.branch, all_noreply = excluded.all_noreply, approved_block_id = excluded.approved_block_id, pushed_at = excluded.pushed_at`;
const SELECT_PUSHED_COMMIT_SQL = "SELECT project_id, commit_sha, branch, all_noreply, approved_block_id, pushed_at FROM front_gate_pushed_commits WHERE project_id = ? AND commit_sha = ?";

export class SqliteFrontGateRepo implements FrontGateStoragePort {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  saveBlockedItem(input: SaveBlockedItemInput): FrontGateBlockedItem {
    this.db.prepare(INSERT_BLOCKED_SQL).run(
      input.id, input.createdAt, input.channel, input.action, input.projectId,
      input.actorKind, input.actorLabel, input.actorScope, input.targetSummary,
      input.contentFingerprint, input.allowable ? 1 : 0, JSON.stringify(input.findings),
    );
    const saved = this.getBlockedItem(input.id);
    if (saved === null) throw new Error(`Failed to reload saved front_gate_blocked row ${input.id}`);
    return saved;
  }

  getBlockedItem(blockId: FrontGateBlockId): FrontGateBlockedItem | null {
    const row = this.db.prepare(SELECT_BLOCKED_BY_ID_SQL).get(blockId);
    return row === undefined ? null : mapBlockedRow(BlockedRowSchema.parse(row));
  }

  listBlockedItems(params: {
    readonly status: "pending" | "approved" | "consumed" | "all";
    readonly limit: number;
  }): readonly FrontGateBlockedItem[] {
    const rows =
      params.status === "all"
        ? this.db.prepare(SELECT_BLOCKED_ALL_SQL).all(params.limit)
        : this.db.prepare(SELECT_BLOCKED_BY_STATUS_SQL).all(params.status, params.limit);
    return rows.map((row) => mapBlockedRow(BlockedRowSchema.parse(row)));
  }

  countPendingBlockedItems(): number {
    const row = this.db.prepare(COUNT_PENDING_SQL).get();
    return CountRowSchema.parse(row).cnt;
  }

  findApprovedCandidates(params: {
    readonly channel: FrontGateChannel;
    readonly action: string;
    readonly projectId: ProjectId | null;
    readonly actorScope: string;
    readonly contentFingerprint: FrontGateFingerprint;
  }): readonly FrontGateBlockedItem[] {
    const rows =
      params.projectId === null
        ? this.db.prepare(FIND_APPROVED_NO_PROJECT_SQL).all(
            params.channel, params.action, params.actorScope, params.contentFingerprint,
          )
        : this.db.prepare(FIND_APPROVED_WITH_PROJECT_SQL).all(
            params.channel, params.action, params.projectId, params.actorScope, params.contentFingerprint,
          );
    return rows.map((row) => mapBlockedRow(BlockedRowSchema.parse(row)));
  }

  approveBlockedItem(params: {
    readonly blockId: FrontGateBlockId;
    readonly approvedAt: string;
  }): FrontGateBlockedItem | null {
    const info = this.db.prepare(UPDATE_APPROVE_SQL).run(params.approvedAt, params.blockId);
    if (Number(info.changes) === 0) return null;
    return this.getBlockedItem(params.blockId);
  }

  consumeApprovedItem(params: {
    readonly blockId: FrontGateBlockId;
    readonly consumedAt: string;
  }): FrontGateBlockedItem | null {
    const info = this.db.prepare(UPDATE_CONSUME_SQL).run(params.consumedAt, params.blockId);
    if (Number(info.changes) === 0) return null;
    return this.getBlockedItem(params.blockId);
  }

  appendAuditEntry(entry: FrontGateAuditEntry): void {
    this.db.prepare(INSERT_AUDIT_SQL).run(
      entry.id, entry.eventType, entry.createdAt, entry.actorKind, entry.actorLabel,
      entry.projectId, entry.channel, entry.action, JSON.stringify(entry.categories),
      JSON.stringify(entry.locations), entry.contentFingerprint, entry.blockId, entry.approvedBy,
    );
  }

  listAuditEntries(limit: number): readonly FrontGateAuditEntry[] {
    return this.db.prepare(SELECT_AUDIT_SQL).all(limit).map((row) => mapAuditRow(AuditRowSchema.parse(row)));
  }

  registerProjectRepo(params: {
    readonly projectId: ProjectId;
    readonly githubRepo: GithubRepoSlug;
    readonly remoteUrl: string;
    readonly updatedAt: string;
  }): void {
    this.db.prepare(UPSERT_PROJECT_REPO_SQL).run(
      params.projectId, params.githubRepo, params.remoteUrl, params.updatedAt,
    );
  }

  getProjectRepo(projectId: ProjectId): {
    readonly projectId: ProjectId;
    readonly githubRepo: GithubRepoSlug;
    readonly remoteUrl: string;
  } | null {
    const row = this.db.prepare(SELECT_PROJECT_REPO_SQL).get(projectId);
    if (row === undefined) return null;
    const parsed = ProjectRepoRowSchema.parse(row);
    return { projectId: parsed.project_id, githubRepo: parsed.github_repo, remoteUrl: parsed.remote_url };
  }

  recordPushedCommit(params: { readonly projectId: ProjectId; readonly commitSha: string; readonly branch: string; readonly allNoreply: boolean; readonly approvedBlockId: FrontGateBlockId | null; readonly pushedAt: string }): void {
    this.db.prepare(UPSERT_PUSHED_COMMIT_SQL).run(params.projectId, params.commitSha.toLowerCase(), params.branch, params.allNoreply ? 1 : 0, params.approvedBlockId, params.pushedAt);
  }

  getVerifiedPushedCommit(projectId: ProjectId, commitSha: string): { readonly projectId: ProjectId; readonly commitSha: string; readonly branch: string; readonly allNoreply: boolean; readonly approvedBlockId: FrontGateBlockId | null; readonly pushedAt: string } | null {
    const row = this.db.prepare(SELECT_PUSHED_COMMIT_SQL).get(projectId, commitSha.toLowerCase());
    if (row === undefined) return null;
    const p = PushedCommitRowSchema.parse(row);
    return { projectId: p.project_id, commitSha: p.commit_sha, branch: p.branch, allNoreply: p.all_noreply === 1, approvedBlockId: p.approved_block_id, pushedAt: p.pushed_at };
  }
}
