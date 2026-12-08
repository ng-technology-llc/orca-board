import { z } from "zod";
import {
  CreateFastTrackWorkGroupInputSchema,
  CreateFastTrackWorkGroupOutputSchema,
  DecideMergeInputSchema,
  DecideMergeOutputSchema,
  GetTaskAccountingInputSchema,
  ListTaskAccountingInputSchema,
  ListTaskAccountingOutputSchema,
  MergePolicySchema,
  RecordPostMergeIssueInputSchema,
  RecordPostMergeIssueOutputSchema,
  SetMergePolicyInputSchema,
  TaskAccountingRecordSchema,
} from "./fast-lane-schemas.ts";
import { defineProcedure } from "./procedure.ts";
import { SEGMENT7_OWNER_ONLY_ACCESS } from "./segment7-access.ts";
import {
  INVALID_WORK_GROUP_STATE_ERROR,
  PLAN_REVISION_CONFLICT_ERROR,
  ROLE_CONCURRENCY_LIMIT_REACHED_ERROR,
  WORK_GROUP_NOT_FOUND_ERROR,
} from "./segment7-errors.ts";

export const createFastTrackWorkGroupProcedure = defineProcedure({
  method: "POST",
  path: "/work-groups/fast-track",
  summary: "Create and dispatch a fast-track work group (worker plus verifier)",
  description:
    "Owner-only endpoint that validates ADR 0009 issue completeness (goal, nonGoals, verificationCriteria) and fast-track path bounds (at most 3 non-critical paths), initializes persistent hub state and task accounting, acquires or queues on scope locks, and dispatches the verifier to stage acceptance tests.",
  tags: ["work-groups"],
  access: SEGMENT7_OWNER_ONLY_ACCESS,
  cli: { exposeToAiCli: false },
})
  .errors({
    ...INVALID_WORK_GROUP_STATE_ERROR,
    ...ROLE_CONCURRENCY_LIMIT_REACHED_ERROR,
  })
  .input(CreateFastTrackWorkGroupInputSchema)
  .output(CreateFastTrackWorkGroupOutputSchema);

export const decideMergeProcedure = defineProcedure({
  method: "POST",
  path: "/work-groups/{workGroupId}/merge/decision",
  summary: "Approve or reject a commit-verified pull request awaiting owner merge approval",
  description:
    "Owner-only one-click merge approval endpoint with optimistic concurrency on expectedCommitSha. When approved after all commit-bound facts (GitHub CI, intact executed acceptance tests, scope, front-desk check, cross-provider check, noreply rebase) pass on the exact same commitSha, executes rebase merge preserving commit authors.",
  tags: ["work-groups"],
  access: SEGMENT7_OWNER_ONLY_ACCESS,
  cli: { exposeToAiCli: false },
})
  .errors({
    ...WORK_GROUP_NOT_FOUND_ERROR,
    ...INVALID_WORK_GROUP_STATE_ERROR,
    ...PLAN_REVISION_CONFLICT_ERROR,
  })
  .input(DecideMergeInputSchema)
  .output(DecideMergeOutputSchema);

export const getMergePolicyProcedure = defineProcedure({
  method: "GET",
  path: "/work-groups/merge-policy",
  summary: "Read whether automatic rebase merge is enabled or owner approval is required",
  description:
    "Owner-only endpoint returning the effective merge gate mode (default autoMergeEnabled=false requires one-click owner approval; enabling it switches to automatic rebase merge once all commit-bound facts pass).",
  tags: ["work-groups"],
  access: SEGMENT7_OWNER_ONLY_ACCESS,
  cli: { exposeToAiCli: false },
})
  .input(z.strictObject({}))
  .output(MergePolicySchema);

export const setMergePolicyProcedure = defineProcedure({
  method: "POST",
  path: "/work-groups/merge-policy",
  summary: "Toggle automatic rebase merge versus one-click owner approval",
  description:
    "Owner-only switch to toggle between requiring one-click owner merge approval (false, default) and automatic rebase merge once all commit-bound merge facts pass (true).",
  tags: ["work-groups"],
  access: SEGMENT7_OWNER_ONLY_ACCESS,
  cli: { exposeToAiCli: false },
})
  .input(SetMergePolicyInputSchema)
  .output(MergePolicySchema);

export const getTaskAccountingProcedure = defineProcedure({
  method: "GET",
  path: "/work-groups/{workGroupId}/accounting",
  summary: "Query per-task token, duration, intervention, rework, and post-merge issue accounting",
  description:
    "Owner-only endpoint returning full per-task accounting for a work group, including conversation-file token totals, owner intervention count, elapsed duration, rework rounds, and post-merge issues.",
  tags: ["work-groups"],
  access: SEGMENT7_OWNER_ONLY_ACCESS,
  cli: { exposeToAiCli: false },
})
  .errors(WORK_GROUP_NOT_FOUND_ERROR)
  .input(GetTaskAccountingInputSchema)
  .output(TaskAccountingRecordSchema);

export const listTaskAccountingProcedure = defineProcedure({
  method: "GET",
  path: "/work-groups/accounting",
  summary: "List per-task accounting records and aggregate summary metrics",
  description:
    "Owner-only query endpoint backing the statistics view: returns filtered per-task accounting records along with aggregate token, intervention, rework, duration, and post-merge issue totals.",
  tags: ["work-groups"],
  access: SEGMENT7_OWNER_ONLY_ACCESS,
  cli: { exposeToAiCli: false },
})
  .input(ListTaskAccountingInputSchema)
  .output(ListTaskAccountingOutputSchema);

export const recordPostMergeIssueProcedure = defineProcedure({
  method: "POST",
  path: "/work-groups/{workGroupId}/accounting/post-merge-issues",
  summary: "Record an issue discovered after a work group merged",
  description:
    "Owner-only endpoint that appends a post-merge regression or defect record to a work group's accounting ledger and increments postMergeIssueCount.",
  tags: ["work-groups"],
  access: SEGMENT7_OWNER_ONLY_ACCESS,
  cli: { exposeToAiCli: false },
})
  .errors(WORK_GROUP_NOT_FOUND_ERROR)
  .input(RecordPostMergeIssueInputSchema)
  .output(RecordPostMergeIssueOutputSchema);
