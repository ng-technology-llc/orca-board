import { isProtectedPath } from "@orca-board/leak-scan";
import type { MergeGateRequiredCheck } from "../../../adapters/config-schema.ts";
import type {
  CheckRunSummary,
  CommitSummary,
  PrFileSummary,
  WorkflowRunSummary,
} from "./merge-gate-github-schemas.ts";
import {
  rejectEvidence,
  type FrontGatePushedCommitsReader,
  type InspectMergeGateResult,
} from "./merge-gate-types.ts";
import { normalizeRepoPath } from "./seal-preflight.ts";

function inspectSingleTouchedPath(
  rawPath: string,
  allowedSet: ReadonlySet<string>,
  touchedPaths: Set<string>,
): InspectMergeGateResult {
  const normalized = normalizeRepoPath(rawPath);
  if (normalized === null || isProtectedPath(normalized)) {
    return rejectEvidence("protected_path", `Changed file touches invalid or protected path: ${rawPath}`);
  }
  if (!allowedSet.has(normalized)) {
    return rejectEvidence("out_of_scope_file", `File outside allowedPaths: ${rawPath}`);
  }
  touchedPaths.add(normalized);
  return { ok: true };
}

export function verifyPrFilesInScope(params: {
  readonly prFiles: readonly PrFileSummary[];
  readonly allowedPaths: readonly string[];
  readonly maxFiles: number;
}): InspectMergeGateResult {
  if (!Number.isSafeInteger(params.maxFiles) || params.maxFiles < 1) {
    return rejectEvidence(
      "too_many_files",
      `Invalid maxFiles limit: ${String(params.maxFiles)}`,
    );
  }
  const allowedSet = new Set<string>();
  for (const rawAllowed of params.allowedPaths) {
    const normalized = normalizeRepoPath(rawAllowed);
    if (normalized !== null) {
      allowedSet.add(normalized);
    }
  }
  const touchedPaths = new Set<string>();
  for (const file of params.prFiles) {
    const newCheck = inspectSingleTouchedPath(file.filename, allowedSet, touchedPaths);
    if (!newCheck.ok) return newCheck;
    if (file.previous_filename !== undefined) {
      const prevCheck = inspectSingleTouchedPath(file.previous_filename, allowedSet, touchedPaths);
      if (!prevCheck.ok) return prevCheck;
    }
  }
  if (touchedPaths.size > params.maxFiles) {
    return rejectEvidence(
      "too_many_files",
      `Changed file count ${String(touchedPaths.size)} exceeds maxFiles ${String(params.maxFiles)}`,
    );
  }
  return { ok: true };
}

export function verifyCommitsFrontGated(
  prCommits: readonly CommitSummary[],
  pushedCommits: FrontGatePushedCommitsReader,
): InspectMergeGateResult {
  for (const commit of prCommits) {
    const record = pushedCommits.getPushedCommit(commit.sha);
    if (record === null || record.sha !== commit.sha) {
      return rejectEvidence("commit_not_front_gated", `Commit not registered by front gate: ${commit.sha}`);
    }
    if (!record.allNoreply) {
      return rejectEvidence("commit_not_front_gated", `Commit failed noreply policy: ${commit.sha}`);
    }
  }
  return { ok: true };
}

function buildSuiteEventsMap(
  workflowRuns: readonly WorkflowRunSummary[],
): ReadonlyMap<number, ReadonlySet<string>> {
  const suiteEvents = new Map<number, Set<string>>();
  for (const run of workflowRuns) {
    const existing = suiteEvents.get(run.check_suite_id);
    if (existing !== undefined) {
      existing.add(run.event);
    } else {
      suiteEvents.set(run.check_suite_id, new Set([run.event]));
    }
  }
  return suiteEvents;
}

function hasMatchingPassingCheck(
  checkRuns: readonly CheckRunSummary[],
  suiteEvents: ReadonlyMap<number, ReadonlySet<string>>,
  required: MergeGateRequiredCheck,
): boolean {
  return checkRuns.some((run) => {
    if (run.name !== required.name) return false;
    if (run.status !== "completed" || run.conclusion !== "success") return false;
    const suiteId = run.check_suite?.id;
    if (suiteId === undefined) return false;
    return suiteEvents.get(suiteId)?.has(required.event) === true;
  });
}

export function verifyChecksAndRequired(params: {
  readonly checkRuns: readonly CheckRunSummary[];
  readonly workflowRuns: readonly WorkflowRunSummary[];
  readonly requiredChecks: readonly MergeGateRequiredCheck[];
  readonly expectedCommitSha: string;
}): InspectMergeGateResult {
  if (params.checkRuns.some((run) => run.head_sha !== params.expectedCommitSha)) {
    return rejectEvidence("evidence_inconsistent", "Check run head_sha does not match expectedCommitSha");
  }
  if (params.workflowRuns.some((run) => run.head_sha !== params.expectedCommitSha)) {
    return rejectEvidence("evidence_inconsistent", "Workflow run head_sha does not match expectedCommitSha");
  }
  const incomplete = params.checkRuns.find((run) => run.status !== "completed");
  if (incomplete !== undefined) {
    return rejectEvidence("check_incomplete", `Check "${incomplete.name}" is ${incomplete.status}`);
  }
  const failed = params.checkRuns.find((run) => run.conclusion !== "success");
  if (failed !== undefined) {
    return rejectEvidence(
      "check_not_success",
      `Check "${failed.name}" concluded with ${String(failed.conclusion)}`,
    );
  }
  if (params.requiredChecks.length === 0) {
    return rejectEvidence("required_check_missing", "Required checks list is empty");
  }
  const suiteEvents = buildSuiteEventsMap(params.workflowRuns);
  for (const required of params.requiredChecks) {
    if (!hasMatchingPassingCheck(params.checkRuns, suiteEvents, required)) {
      return rejectEvidence(
        "required_check_missing",
        `Missing required check "${required.name}" for event "${required.event}"`,
      );
    }
  }
  return { ok: true };
}
