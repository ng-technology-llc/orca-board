import { defineProcedure } from "../api-definition/procedure.ts";
import {
  DecideMergeInputSchema,
  DecideMergeOutputSchema,
  StartFastLaneInputSchema,
  StartFastLaneOutputSchema,
} from "../work-groups/fast-lane-io.ts";
import {
  SEGMENT7_BOUND_PROJECT_READ_SCOPE,
  SEGMENT7_OWNER_ONLY_ACCESS,
} from "./hub-access.ts";
import {
  INVALID_WORK_GROUP_STATE_ERROR,
  WORK_GROUP_NOT_FOUND_ERROR,
} from "./hub-errors.ts";

export const startFastLaneProcedure = defineProcedure({
  method: "POST",
  path: "/work-groups/fast-lane",
  summary: "Start a fast-track work group with frozen concrete allowedPaths",
  description:
    "Starts a fast-track work group and its single sub-task in awaiting_acceptance_tests (or queued if scope lock is held by an overlapping work group), freezing concrete allowedPaths and acquiring the project scope lock. Callable by owner or the project's bound liaison.",
  tags: ["work-groups"],
  access: {
    auth: "bearer",
    allowedIdentities: ["owner", "role"],
    allowedRoles: ["liaison"],
  },
  scope: SEGMENT7_BOUND_PROJECT_READ_SCOPE,
  cli: { exposeToAiCli: true },
})
  .errors(INVALID_WORK_GROUP_STATE_ERROR)
  .input(StartFastLaneInputSchema)
  .output(StartFastLaneOutputSchema);

export const decideMergeProcedure = defineProcedure({
  method: "POST",
  path: "/work-groups/{workGroupId}/merge/decision",
  summary: "Approve or reject a fast-track sub-task awaiting owner merge approval",
  description:
    "Owner-only decision endpoint requiring expectedCommitSha to match the sub-task's current headSha while in awaiting_owner_merge_approval. Approving enters merging and triggers rebase merge on that exact SHA; rejecting sends the sub-task to rework_required (recording optional comment only in business storage). Role credentials are strictly forbidden.",
  tags: ["work-groups"],
  access: SEGMENT7_OWNER_ONLY_ACCESS,
  cli: { exposeToAiCli: false, exposeToOwnerCli: true },
})
  .errors({
    ...WORK_GROUP_NOT_FOUND_ERROR,
    ...INVALID_WORK_GROUP_STATE_ERROR,
  })
  .input(DecideMergeInputSchema)
  .output(DecideMergeOutputSchema);
