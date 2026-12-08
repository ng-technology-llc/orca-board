import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import type {
  ProjectId,
  RoleQuestion,
  RoleQuestionAnswer,
  RoleQuestionId,
  RoleReportKind,
  RoleReportRecord,
  WorkGroupId,
} from "@orca-board/contract";
import {
  AcceptanceManifestRowSchema,
  MergePolicyRowSchema,
  MergeVerificationRowSchema,
  RoleQuestionRowSchema,
  RoleReportRowSchema,
  Step7RecoveryRowSchema,
  WorkGroupSpecRowSchema,
  mapAcceptanceManifestRow,
  mapMergeVerificationRow,
  mapRoleQuestionRow,
  mapRoleReportRow,
  mapStep7RecoveryRow,
  mapWorkGroupSpecRow,
  type StoredAcceptanceManifest,
  type StoredMergePolicyOverride,
  type StoredMergeVerification,
  type StoredStep7Recovery,
  type StoredWorkGroupSpec,
} from "./sqlite-fast-lane-models.ts";

export type {
  StoredAcceptanceManifest,
  StoredMergePolicyOverride,
  StoredMergeVerification,
  StoredStep7Recovery,
  StoredWorkGroupSpec,
} from "./sqlite-fast-lane-models.ts";

export interface FastLaneStoragePort {
  saveWorkGroupSpec(spec: StoredWorkGroupSpec): StoredWorkGroupSpec;
  getWorkGroupSpec(workGroupId: WorkGroupId): StoredWorkGroupSpec | null;
  listWorkGroupSpecs(projectId?: ProjectId): readonly StoredWorkGroupSpec[];
  setWorkGroupScopeLocked(workGroupId: WorkGroupId, locked: boolean, updatedAt: string): void;
  markWorkGroupEscalated(workGroupId: WorkGroupId, reason: string, updatedAt: string): void;
  sealAcceptanceManifest(manifest: StoredAcceptanceManifest): boolean;
  getAcceptanceManifest(workGroupId: WorkGroupId, issueNumber: number): StoredAcceptanceManifest | null;
  saveRoleReport(record: RoleReportRecord): void;
  listRoleReports(workGroupId: WorkGroupId, kind?: RoleReportKind): readonly RoleReportRecord[];
  saveRoleQuestion(question: RoleQuestion): void;
  getRoleQuestion(questionId: RoleQuestionId): RoleQuestion | null;
  listRoleQuestions(filter?: { readonly projectId?: ProjectId; readonly workGroupId?: WorkGroupId }): readonly RoleQuestion[];
  answerRoleQuestion(params: { readonly questionId: RoleQuestionId; readonly answer: RoleQuestionAnswer }): RoleQuestion | null;
  nextQuestionNumber(projectId: ProjectId): number;
  upsertMergeVerification(record: StoredMergeVerification): StoredMergeVerification;
  getMergeVerification(workGroupId: WorkGroupId, issueNumber: number): StoredMergeVerification | null;
  getMergePolicyOverride(): StoredMergePolicyOverride | null;
  setMergePolicyOverride(autoMergeEnabled: boolean, updatedAt: string): StoredMergePolicyOverride;
  getStep7Recovery(workGroupId: WorkGroupId, issueNumber: number): StoredStep7Recovery | null;
  upsertStep7Recovery(record: StoredStep7Recovery): StoredStep7Recovery;
}

const MaxQnumRowSchema = z.object({ max_num: z.number().int().nonnegative() });

const DEFAULT_POLICY_SCOPE = "global";

const UPSERT_SPEC_SQL = `INSERT INTO hub_work_group_specs (
  work_group_id, project_id, issue_number, title, goal, non_goals, verification_criteria,
  allowed_paths_json, is_bug_fix, token_budget_limit, allow_unisolated_fallback,
  escalated_from_fast_track, escalation_reason, scope_locked, scope_revision, created_at, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(work_group_id) DO UPDATE SET
  title = excluded.title, allowed_paths_json = excluded.allowed_paths_json,
  escalated_from_fast_track = excluded.escalated_from_fast_track, escalation_reason = excluded.escalation_reason,
  scope_locked = excluded.scope_locked, scope_revision = excluded.scope_revision, updated_at = excluded.updated_at`;
const SELECT_SPEC_SQL = "SELECT * FROM hub_work_group_specs WHERE work_group_id = ?";
const SELECT_ALL_SPECS_SQL = "SELECT * FROM hub_work_group_specs ORDER BY created_at ASC, work_group_id ASC";
const SELECT_PROJ_SPECS_SQL = "SELECT * FROM hub_work_group_specs WHERE project_id = ? ORDER BY created_at ASC, work_group_id ASC";
const UPDATE_SCOPE_LOCK_SQL = "UPDATE hub_work_group_specs SET scope_locked = ?, updated_at = ? WHERE work_group_id = ?";
const UPDATE_ESCALATED_SQL = "UPDATE hub_work_group_specs SET escalated_from_fast_track = 1, escalation_reason = ?, scope_locked = 0, updated_at = ? WHERE work_group_id = ?";
const INSERT_MANIFEST_SQL = `INSERT OR IGNORE INTO hub_acceptance_manifests (
  work_group_id, issue_number, commit_sha, test_files_json, sealed_by_role_instance_id, sealed_at
) VALUES (?, ?, ?, ?, ?, ?)`;
const SELECT_MANIFEST_SQL = "SELECT * FROM hub_acceptance_manifests WHERE work_group_id = ? AND issue_number = ?";
const INSERT_REPORT_SQL = `INSERT INTO hub_role_reports (
  report_id, work_group_id, issue_number, kind, submitted_by_role, submitted_by_role_instance_id, payload_json, recorded_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`;
const SELECT_REPORTS_WG_SQL = "SELECT * FROM hub_role_reports WHERE work_group_id = ? ORDER BY recorded_at ASC, report_id ASC";
const SELECT_REPORTS_KIND_SQL = "SELECT * FROM hub_role_reports WHERE work_group_id = ? AND kind = ? ORDER BY recorded_at ASC, report_id ASC";
const INSERT_QUESTION_SQL = `INSERT INTO hub_role_questions (
  question_id, question_number, project_id, work_group_id, issue_number, asked_by_role,
  routed_by_liaison, summary, details, options_json, status, answer_json, asked_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`;
const SELECT_QUESTION_SQL = "SELECT * FROM hub_role_questions WHERE question_id = ?";
const SELECT_ALL_QUESTIONS_SQL = "SELECT * FROM hub_role_questions ORDER BY asked_at ASC, question_id ASC";
const SELECT_PROJ_QUESTIONS_SQL = "SELECT * FROM hub_role_questions WHERE project_id = ? ORDER BY asked_at ASC, question_id ASC";
const SELECT_WG_QUESTIONS_SQL = "SELECT * FROM hub_role_questions WHERE work_group_id = ? ORDER BY asked_at ASC, question_id ASC";
const ANSWER_QUESTION_SQL = "UPDATE hub_role_questions SET status = 'answered', answer_json = ? WHERE question_id = ? AND status = 'pending'";
const SELECT_MAX_QNUM_SQL = "SELECT COALESCE(MAX(question_number), 0) AS max_num FROM hub_role_questions WHERE project_id = ?";
const UPSERT_MERGE_SQL = `INSERT INTO hub_merge_verifications (
  work_group_id, issue_number, commit_sha, pr_number, ci_passed, acceptance_tests_intact,
  acceptance_tests_executed_in_ci, bug_repro_failed_on_base, cross_provider_verified, verifier_passed,
  within_frozen_scope, front_desk_passed, preserve_author_noreply, approval_status,
  approved_commit_sha, merged_at, merge_commit_sha, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(work_group_id, issue_number) DO UPDATE SET
  commit_sha = excluded.commit_sha, pr_number = excluded.pr_number, ci_passed = excluded.ci_passed,
  acceptance_tests_intact = excluded.acceptance_tests_intact,
  acceptance_tests_executed_in_ci = excluded.acceptance_tests_executed_in_ci,
  bug_repro_failed_on_base = excluded.bug_repro_failed_on_base,
  cross_provider_verified = excluded.cross_provider_verified, verifier_passed = excluded.verifier_passed,
  within_frozen_scope = excluded.within_frozen_scope, front_desk_passed = excluded.front_desk_passed,
  preserve_author_noreply = excluded.preserve_author_noreply, approval_status = excluded.approval_status,
  approved_commit_sha = excluded.approved_commit_sha, merged_at = excluded.merged_at,
  merge_commit_sha = excluded.merge_commit_sha, updated_at = excluded.updated_at`;
const SELECT_MERGE_SQL = "SELECT * FROM hub_merge_verifications WHERE work_group_id = ? AND issue_number = ?";
const SELECT_POLICY_SQL = "SELECT scope_key, auto_merge_enabled, updated_at FROM hub_merge_policy WHERE scope_key = ?";
const UPSERT_POLICY_SQL = `INSERT INTO hub_merge_policy (scope_key, auto_merge_enabled, updated_at)
VALUES (?, ?, ?) ON CONFLICT(scope_key) DO UPDATE SET auto_merge_enabled = excluded.auto_merge_enabled, updated_at = excluded.updated_at`;
const SELECT_STEP7_SQL = "SELECT * FROM hub_step7_recovery WHERE work_group_id = ? AND issue_number = ?";
const UPSERT_STEP7_SQL = `INSERT INTO hub_step7_recovery (
  work_group_id, issue_number, restart_attempted, diagnostician_invoked, escalated_to_owner, last_trigger_reason, updated_at
) VALUES (?, ?, ?, ?, ?, ?, ?)
ON CONFLICT(work_group_id, issue_number) DO UPDATE SET
  restart_attempted = excluded.restart_attempted, diagnostician_invoked = excluded.diagnostician_invoked,
  escalated_to_owner = excluded.escalated_to_owner, last_trigger_reason = excluded.last_trigger_reason, updated_at = excluded.updated_at`;

export class SqliteFastLaneRepo implements FastLaneStoragePort {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  saveWorkGroupSpec(spec: StoredWorkGroupSpec): StoredWorkGroupSpec {
    this.db.prepare(UPSERT_SPEC_SQL).run(
      spec.workGroupId, spec.projectId, spec.issueNumber, spec.title, spec.goal, spec.nonGoals,
      spec.verificationCriteria, JSON.stringify(spec.allowedPaths), spec.isBugFix ? 1 : 0,
      spec.tokenBudgetLimit, spec.allowUnisolatedFallback ? 1 : 0, spec.escalatedFromFastTrack ? 1 : 0,
      spec.escalationReason, spec.scopeLocked ? 1 : 0, spec.scopeRevision, spec.createdAt, spec.updatedAt,
    );
    const saved = this.getWorkGroupSpec(spec.workGroupId);
    if (saved === null) throw new Error(`Failed to reload work group spec ${spec.workGroupId}`);
    return saved;
  }

  getWorkGroupSpec(workGroupId: WorkGroupId): StoredWorkGroupSpec | null {
    const row = this.db.prepare(SELECT_SPEC_SQL).get(workGroupId);
    return row === undefined ? null : mapWorkGroupSpecRow(WorkGroupSpecRowSchema.parse(row));
  }

  listWorkGroupSpecs(projectId?: ProjectId): readonly StoredWorkGroupSpec[] {
    const rows = projectId !== undefined
      ? this.db.prepare(SELECT_PROJ_SPECS_SQL).all(projectId)
      : this.db.prepare(SELECT_ALL_SPECS_SQL).all();
    return rows.map((r) => mapWorkGroupSpecRow(WorkGroupSpecRowSchema.parse(r)));
  }

  setWorkGroupScopeLocked(workGroupId: WorkGroupId, locked: boolean, updatedAt: string): void {
    this.db.prepare(UPDATE_SCOPE_LOCK_SQL).run(locked ? 1 : 0, updatedAt, workGroupId);
  }

  markWorkGroupEscalated(workGroupId: WorkGroupId, reason: string, updatedAt: string): void {
    this.db.prepare(UPDATE_ESCALATED_SQL).run(reason, updatedAt, workGroupId);
  }

  sealAcceptanceManifest(manifest: StoredAcceptanceManifest): boolean {
    const res = this.db.prepare(INSERT_MANIFEST_SQL).run(
      manifest.workGroupId, manifest.issueNumber, manifest.commitSha.toLowerCase(),
      JSON.stringify(manifest.testFiles), manifest.sealedByRoleInstanceId, manifest.sealedAt,
    );
    return Number(res.changes) === 1;
  }

  getAcceptanceManifest(workGroupId: WorkGroupId, issueNumber: number): StoredAcceptanceManifest | null {
    const row = this.db.prepare(SELECT_MANIFEST_SQL).get(workGroupId, issueNumber);
    return row === undefined ? null : mapAcceptanceManifestRow(AcceptanceManifestRowSchema.parse(row));
  }

  saveRoleReport(record: RoleReportRecord): void {
    this.db.prepare(INSERT_REPORT_SQL).run(
      record.reportId, record.payload.workGroupId, record.payload.issueNumber, record.payload.kind,
      record.submittedByRole, record.submittedByRoleInstanceId, JSON.stringify(record.payload), record.recordedAt,
    );
  }

  listRoleReports(workGroupId: WorkGroupId, kind?: RoleReportKind): readonly RoleReportRecord[] {
    const rows = kind !== undefined
      ? this.db.prepare(SELECT_REPORTS_KIND_SQL).all(workGroupId, kind)
      : this.db.prepare(SELECT_REPORTS_WG_SQL).all(workGroupId);
    return rows.map((r) => mapRoleReportRow(RoleReportRowSchema.parse(r)));
  }

  saveRoleQuestion(question: RoleQuestion): void {
    this.db.prepare(INSERT_QUESTION_SQL).run(
      question.questionId, question.questionNumber, question.projectId, question.workGroupId,
      question.issueNumber, question.askedByRole, question.routedByLiaison ? 1 : 0,
      question.summary, question.details, JSON.stringify(question.options), question.status,
      question.answer === null ? null : JSON.stringify(question.answer), question.askedAt,
    );
  }

  getRoleQuestion(questionId: RoleQuestionId): RoleQuestion | null {
    const row = this.db.prepare(SELECT_QUESTION_SQL).get(questionId);
    return row === undefined ? null : mapRoleQuestionRow(RoleQuestionRowSchema.parse(row));
  }

  listRoleQuestions(filter?: { readonly projectId?: ProjectId; readonly workGroupId?: WorkGroupId }): readonly RoleQuestion[] {
    const rows = filter?.workGroupId !== undefined
      ? this.db.prepare(SELECT_WG_QUESTIONS_SQL).all(filter.workGroupId)
      : filter?.projectId !== undefined
        ? this.db.prepare(SELECT_PROJ_QUESTIONS_SQL).all(filter.projectId)
        : this.db.prepare(SELECT_ALL_QUESTIONS_SQL).all();
    return rows.map((r) => mapRoleQuestionRow(RoleQuestionRowSchema.parse(r)));
  }

  answerRoleQuestion(params: { readonly questionId: RoleQuestionId; readonly answer: RoleQuestionAnswer }): RoleQuestion | null {
    const res = this.db.prepare(ANSWER_QUESTION_SQL).run(JSON.stringify(params.answer), params.questionId);
    return Number(res.changes) === 1 ? this.getRoleQuestion(params.questionId) : null;
  }

  nextQuestionNumber(projectId: ProjectId): number {
    const row = this.db.prepare(SELECT_MAX_QNUM_SQL).get(projectId);
    return row === undefined ? 1 : MaxQnumRowSchema.parse(row).max_num + 1;
  }

  upsertMergeVerification(record: StoredMergeVerification): StoredMergeVerification {
    const f = record.facts;
    this.db.prepare(UPSERT_MERGE_SQL).run(
      record.workGroupId, record.issueNumber, f.commitSha?.toLowerCase() ?? null, record.prNumber,
      f.ciPassed ? 1 : 0, f.acceptanceTestsIntact ? 1 : 0, f.acceptanceTestsExecutedInCi === true ? 1 : 0,
      f.bugReproFailedOnBase === null ? null : f.bugReproFailedOnBase ? 1 : 0,
      f.crossProviderVerified ? 1 : 0, f.verifierPassed ? 1 : 0, f.withinFrozenScope ? 1 : 0,
      f.frontDeskPassed ? 1 : 0, f.preserveAuthorNoreply ? 1 : 0, record.approvalStatus,
      record.approvedCommitSha?.toLowerCase() ?? null, record.mergedAt,
      record.mergeCommitSha?.toLowerCase() ?? null, record.updatedAt,
    );
    const saved = this.getMergeVerification(record.workGroupId, record.issueNumber);
    if (saved === null) throw new Error(`Failed to reload merge verification ${record.workGroupId}#${String(record.issueNumber)}`);
    return saved;
  }

  getMergeVerification(workGroupId: WorkGroupId, issueNumber: number): StoredMergeVerification | null {
    const row = this.db.prepare(SELECT_MERGE_SQL).get(workGroupId, issueNumber);
    return row === undefined ? null : mapMergeVerificationRow(MergeVerificationRowSchema.parse(row));
  }

  getMergePolicyOverride(): StoredMergePolicyOverride | null {
    const row = this.db.prepare(SELECT_POLICY_SQL).get(DEFAULT_POLICY_SCOPE);
    if (row === undefined) return null;
    const p = MergePolicyRowSchema.parse(row);
    return { autoMergeEnabled: p.auto_merge_enabled === 1, updatedAt: p.updated_at };
  }

  setMergePolicyOverride(autoMergeEnabled: boolean, updatedAt: string): StoredMergePolicyOverride {
    this.db.prepare(UPSERT_POLICY_SQL).run(DEFAULT_POLICY_SCOPE, autoMergeEnabled ? 1 : 0, updatedAt);
    return { autoMergeEnabled, updatedAt };
  }

  getStep7Recovery(workGroupId: WorkGroupId, issueNumber: number): StoredStep7Recovery | null {
    const row = this.db.prepare(SELECT_STEP7_SQL).get(workGroupId, issueNumber);
    return row === undefined ? null : mapStep7RecoveryRow(Step7RecoveryRowSchema.parse(row));
  }

  upsertStep7Recovery(record: StoredStep7Recovery): StoredStep7Recovery {
    this.db.prepare(UPSERT_STEP7_SQL).run(
      record.workGroupId, record.issueNumber, record.restartAttempted ? 1 : 0,
      record.diagnosticianInvoked ? 1 : 0, record.escalatedToOwner ? 1 : 0,
      record.lastTriggerReason, record.updatedAt,
    );
    const saved = this.getStep7Recovery(record.workGroupId, record.issueNumber);
    if (saved === null) throw new Error(`Failed to reload step7 recovery ${record.workGroupId}#${String(record.issueNumber)}`);
    return saved;
  }
}
