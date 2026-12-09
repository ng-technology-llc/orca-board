import { describe, expect, it } from "vitest";
import {
  AcceptanceTestFileManifestSchema,
  AnswerRoleQuestionInputSchema,
  AskRoleQuestionInputSchema,
  DeliveryEvidenceSchema,
  ListRoleReportsOutputSchema,
  MAX_LIAISON_NOTES_PER_PROJECT,
  ProjectDossierSchema,
  SubmitRoleReportInputSchema,
  UpsertLiaisonNoteInputSchema,
  deriveRemoteProjectId,
} from "../index.ts";

const TS = "2026-12-07T09:00:00Z";
const SHA = "0123456789abcdef0123456789abcdef01234567";
const SHA256 =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const PROJECT_ID =
  deriveRemoteProjectId("https://github.com/ng-technology-llc/orca-board.git") ??
  "";

const VALID_REPORTS = [
  {
    kind: "plan_submitted",
    workGroupId: "m1:wg-109",
    issueNumber: 109,
    planSummary: "Add Segment 7 contract.",
    plannedScope: ["packages/contract/src/**"],
    subTasks: [
      {
        issueNumber: 109,
        title: "Contract",
        dependsOnIssueNumbers: [],
        targetPaths: ["packages/contract/src/**"],
        isBugFix: false,
      },
    ],
  },
  {
    kind: "blind_review_completed",
    workGroupId: "m1:wg-109",
    issueNumber: 109,
    planRevision: 1,
    verdict: "passed",
    findings: "Plan is complete.",
  },
  {
    kind: "plan_briefing_submitted",
    workGroupId: "m1:wg-109",
    issueNumber: 109,
    planRevision: 1,
    plainSummary: "Adds Segment 7 work-group, role, and panel review APIs.",
    scenarios: [{ title: "Approve", description: "Freeze scope and dispatch workers." }],
  },
  {
    kind: "acceptance_tests_staged",
    workGroupId: "m1:wg-109",
    issueNumber: 109,
    commitSha: SHA,
    testFiles: [
      {
        path: "packages/contract/src/segment7-contract.test.ts",
        blobOid: SHA,
        sha256: SHA256,
        mode: "100644",
      },
    ],
  },
  {
    kind: "worker_completed",
    workGroupId: "m1:wg-109",
    issueNumber: 109,
    prNumber: 121,
    commitSha: SHA,
    changedPaths: ["packages/contract/src/segment7-contract.ts"],
    summary: "Implemented contract and passed checks.",
  },
  {
    kind: "verification_completed",
    workGroupId: "m1:wg-109",
    issueNumber: 109,
    commitSha: SHA,
    verdict: "passed",
    feedback: "All acceptance tests pass.",
  },
  {
    kind: "audit_completed",
    workGroupId: "m1:wg-109",
    issueNumber: 109,
    auditRound: 2,
    verdict: "failed",
    rootCauseScope: "plan_or_issue",
    findings: "Issue omitted scope lock queueing.",
  },
  {
    kind: "diagnosis_completed",
    workGroupId: "m1:wg-109",
    issueNumber: 109,
    rootCause: "Ambiguous acceptance criteria",
    recommendedAction: "revise_plan",
    details: "Planner should clarify queueing behavior.",
  },
  {
    kind: "panel_review_submitted",
    workGroupId: "m1:wg-109",
    issueNumber: 109,
    panelReviewId: "pnl:0194b8c2a1f0",
    recommendedIssueChanges: ["Clarify scope lock state."],
    findings: "Scope lock state needs explicit queueing.",
  },
  {
    kind: "panel_synthesis_submitted",
    workGroupId: "m1:wg-109",
    issueNumber: 109,
    panelReviewId: "pnl:0194b8c2a1f0",
    consensusItems: [
      {
        itemId: "pi:0001",
        title: "Add scope lock queue",
        description: "Queue overlapping groups.",
        appliedToIssue: true,
      },
    ],
    divergences: [],
  },
  {
    kind: "final_delivery_reported",
    workGroupId: "m1:wg-109",
    issueNumber: 109,
    summary: "Segment 7 contract merged and verified.",
    evidence: [
      {
        kind: "pr_url",
        label: "PR #121",
        url: "https://github.com/ng-technology-llc/orca-board/pull/121",
        note: null,
      },
    ],
  },
] as const;

describe("Segment 7 role questions and reports positive cases", () => {
  it("accepts role questions and all 11 structured role report variants", () => {
    expect(
      AskRoleQuestionInputSchema.safeParse({
        projectId: PROJECT_ID,
        workGroupId: "m1:wg-109",
        issueNumber: 109,
        summary: "Keep quota slots opaque?",
        details: "Should quota API omit raw account addresses?",
        options: [
          {
            optionId: "opaque",
            label: "Opaque accountSlot",
            rationale: "Avoids leaking account addresses.",
            recommended: true,
          },
        ],
      }).success,
    ).toBe(true);
    expect(
      AnswerRoleQuestionInputSchema.safeParse({
        questionId: "rq:0194b8c2a1f0",
        selectedOptionId: "opaque",
        text: "Use opaque accountSlot only.",
      }).success,
    ).toBe(true);
    for (const report of VALID_REPORTS) {
      expect(
        SubmitRoleReportInputSchema.safeParse(report).success,
        `report kind failed: ${report.kind}`,
      ).toBe(true);
    }
  });
});

describe("Segment 7 report negative cases", () => {
  it("rejects inconsistent audit rootCauseScope, tampered test mode, unsafe URLs, and duplicate synthesis", () => {
    const baseAudit = {
      kind: "audit_completed",
      workGroupId: "m1:wg-109",
      issueNumber: 109,
      auditRound: 2,
      findings: "Mismatch.",
    };
    expect(
      SubmitRoleReportInputSchema.safeParse({ ...baseAudit, verdict: "passed", rootCauseScope: "code" }).success,
    ).toBe(false);
    expect(
      SubmitRoleReportInputSchema.safeParse({ ...baseAudit, verdict: "failed", rootCauseScope: "none" }).success,
    ).toBe(false);
    expect(
      AcceptanceTestFileManifestSchema.safeParse({
        path: "packages/contract/src/test.ts",
        blobOid: SHA,
        sha256: SHA256,
        mode: "120000",
      }).success,
    ).toBe(false);
    expect(
      DeliveryEvidenceSchema.safeParse({
        kind: "pr_url",
        label: "Bad URL",
        url: "file:///home/alice/report.png",
        note: null,
      }).success,
    ).toBe(false);
    const synPayload = VALID_REPORTS[9];
    expect(
      ListRoleReportsOutputSchema.safeParse({
        workGroupId: "m1:wg-109",
        reports: [
          { reportId: "rpt:0194b8c2a1f0", submittedByRole: "panel_synthesizer", submittedByRoleInstanceId: "rol:0194b8c2a1f0", recordedAt: TS, payload: synPayload },
          { reportId: "rpt:0194b8c2a1f1", submittedByRole: "panel_synthesizer", submittedByRoleInstanceId: "rol:0194b8c2a1f1", recordedAt: TS, payload: synPayload },
        ],
      }).success,
    ).toBe(false);
  });
});

describe("Segment 7 liaison dossier negative cases", () => {
  it("rejects >10 liaison notes and conflicting noteId/replaceNoteId", () => {
    const elevenNotes = [...Array(MAX_LIAISON_NOTES_PER_PROJECT + 1).keys()].map((i) => ({
      noteId: `nte:0194b8c2a1f${String(i)}`,
      projectId: PROJECT_ID,
      text: `Guideline ${String(i + 1)}`,
      sourceIssueNumber: 109,
      updatedAt: TS,
    }));
    expect(
      ProjectDossierSchema.safeParse({
        projectId: PROJECT_ID,
        generatedAt: TS,
        liveState: { activeWorkGroups: [], pendingQuestions: [], openIssueNumbers: [109] },
        notes: elevenNotes,
      }).success,
    ).toBe(false);
    expect(
      UpsertLiaisonNoteInputSchema.safeParse({
        projectId: PROJECT_ID,
        noteId: "nte:0194b8c2a1f0",
        replaceNoteId: "nte:0194b8c2a1f1",
        text: "Cannot pass both IDs.",
      }).success,
    ).toBe(false);
  });
});
