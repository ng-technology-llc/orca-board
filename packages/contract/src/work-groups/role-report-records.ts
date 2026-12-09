import { z } from "zod";
import {
  IsoTimestampSchema,
  RoleInstanceIdSchema,
  WorkGroupIdSchema,
} from "../shared/identifiers.ts";
import { RoleReportIdSchema } from "../shared/collaboration-identifiers.ts";
import { PanelModelRefSchema } from "./panel-reviews.ts";
import { WorkGroupStateSchema } from "./work-groups.ts";
import {
  RoleReportKindSchema,
  SubmitRoleReportInputSchema,
  canRoleSubmitReportKind,
} from "./role-communications.ts";
import { RoleKindSchema } from "../shared/vocabulary.ts";

export const RoleReportRecordSchema = z
  .strictObject({
    reportId: RoleReportIdSchema,
    submittedByRole: RoleKindSchema,
    submittedByRoleInstanceId: RoleInstanceIdSchema.nullable(),
    derivedModel: PanelModelRefSchema.nullable().optional(),
    recordedAt: IsoTimestampSchema,
    payload: SubmitRoleReportInputSchema,
  })
  .superRefine((rec, ctx) => {
    if (!canRoleSubmitReportKind(rec.submittedByRole, rec.payload.kind)) {
      ctx.addIssue({
        code: "custom",
        path: ["submittedByRole"],
        message: `role "${rec.submittedByRole}" is not allowed to submit report kind "${rec.payload.kind}"`,
      });
    }
    if (
      rec.payload.kind === "panel_review_submitted" &&
      rec.submittedByRoleInstanceId === null
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["submittedByRoleInstanceId"],
        message: "panel_review_submitted requires non-null submittedByRoleInstanceId",
      });
    }
  });
export type RoleReportRecord = z.infer<typeof RoleReportRecordSchema>;

export const SubmitRoleReportOutputSchema = z.strictObject({
  reportId: RoleReportIdSchema,
  workGroupId: WorkGroupIdSchema,
  kind: RoleReportKindSchema,
  recordedAt: IsoTimestampSchema,
  resultingWorkGroupState: WorkGroupStateSchema,
});
export type SubmitRoleReportOutput = z.infer<
  typeof SubmitRoleReportOutputSchema
>;

export const ListRoleReportsInputSchema = z.strictObject({
  workGroupId: WorkGroupIdSchema,
  kind: RoleReportKindSchema.optional(),
});
export type ListRoleReportsInput = z.infer<typeof ListRoleReportsInputSchema>;

interface PanelReportScanState {
  synthesisCount: number;
  seenPanelReviewId: string | null;
  readonly seenMemberKeys: Set<string>;
}

function checkPanelReportRecord(
  rec: RoleReportRecord,
  index: number,
  state: PanelReportScanState,
  ctx: z.RefinementCtx,
): void {
  const { payload } = rec;
  if (
    payload.kind !== "panel_review_submitted" &&
    payload.kind !== "panel_synthesis_submitted"
  ) {
    return;
  }
  if (
    state.seenPanelReviewId !== null &&
    state.seenPanelReviewId !== payload.panelReviewId
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["reports", index, "payload", "panelReviewId"],
      message: "a work group may trigger at most one panelReviewId",
    });
  }
  state.seenPanelReviewId = payload.panelReviewId;
  if (payload.kind === "panel_synthesis_submitted") {
    state.synthesisCount += 1;
    if (state.synthesisCount > 1) {
      ctx.addIssue({
        code: "custom",
        path: ["reports", index],
        message: "panel review synthesis may occur at most once per work group",
      });
    }
    return;
  }
  if (rec.submittedByRoleInstanceId === null) {
    return;
  }
  const key = `${payload.panelReviewId}:${rec.submittedByRoleInstanceId}`;
  if (state.seenMemberKeys.has(key)) {
    ctx.addIssue({
      code: "custom",
      path: ["reports", index],
      message: "duplicate panel_review_submitted for the same role instance",
    });
  }
  state.seenMemberKeys.add(key);
}

function validateRoleReportsList(
  output: {
    readonly workGroupId: string;
    readonly reports: readonly RoleReportRecord[];
  },
  ctx: z.RefinementCtx,
): void {
  const state: PanelReportScanState = {
    synthesisCount: 0,
    seenPanelReviewId: null,
    seenMemberKeys: new Set<string>(),
  };
  for (let i = 0; i < output.reports.length; i += 1) {
    const rec = output.reports[i];
    if (rec === undefined) {
      continue;
    }
    if (rec.payload.workGroupId !== output.workGroupId) {
      ctx.addIssue({
        code: "custom",
        path: ["reports", i, "payload", "workGroupId"],
        message: "report workGroupId must match enclosing ListRoleReportsOutput workGroupId",
      });
    }
    checkPanelReportRecord(rec, i, state, ctx);
  }
}

export const ListRoleReportsOutputSchema = z
  .strictObject({
    workGroupId: WorkGroupIdSchema,
    reports: z.array(RoleReportRecordSchema),
  })
  .superRefine(validateRoleReportsList);
export type ListRoleReportsOutput = z.infer<typeof ListRoleReportsOutputSchema>;
