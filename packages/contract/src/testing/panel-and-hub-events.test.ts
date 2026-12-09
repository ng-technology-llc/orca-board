import { describe, expect, it } from "vitest";
import {
  DecidePanelDivergencesInputSchema,
  DecidePanelDivergencesOutputSchema,
  PanelReviewSchema,
  Segment7BoardEventSchema,
  deriveRemoteProjectId,
  shouldApplySegment7BoardEvent,
} from "../index.ts";

const TS = "2026-12-07T09:00:00Z";
const PROJECT_ID =
  deriveRemoteProjectId("https://github.com/ng-technology-llc/orca-board.git") ??
  "";

const BASE_PANEL_REVIEW = {
  panelReviewId: "pnl:0194b8c2a1f0",
  workGroupId: "m1:wg-109",
  issueNumber: 109,
  triggeredByAuditRound: 2 as const,
  rootCauseScope: "plan_or_issue" as const,
  status: "awaiting_owner_decision" as const,
  plannerProvider: "claude_code" as const,
  synthesizerProvider: "agy" as const,
  singleProviderFallback: false,
  members: [
    {
      memberId: "pm:claude1",
      provider: "claude_code" as const,
      model: "claude-opus-5-5",
      status: "submitted" as const,
      summary: "Option A preferred.",
      recommendedIssueChanges: ["Update scope"],
      submittedAt: TS,
    },
    {
      memberId: "pm:agy001",
      provider: "agy" as const,
      model: "gemini-4-carbon",
      status: "submitted" as const,
      summary: "Option B preferred.",
      recommendedIssueChanges: ["Clarify queueing"],
      submittedAt: TS,
    },
  ],
  consensusItems: [],
  divergences: [
    {
      divergenceId: "div:scope1",
      topic: "Queue policy",
      question: "FIFO or priority queue for scope locks?",
      options: [
        {
          optionId: "fifo",
          supportedBy: [{ provider: "claude_code" as const, model: "claude-opus-5-5" }],
          position: "Strict FIFO",
          tradeoffs: "Simple and predictable",
        },
        {
          optionId: "priority",
          supportedBy: [{ provider: "agy" as const, model: "gemini-4-carbon" }],
          position: "Bug-fix priority",
          tradeoffs: "Adds starvation edge cases",
        },
      ],
      resolution: null,
    },
  ],
  createdAt: TS,
  resolvedAt: null,
};

describe("Segment 7 panel review schema invariants", () => {
  it("enforces cross-provider synthesizer, multi-provider members, and unique members", () => {
    expect(PanelReviewSchema.safeParse(BASE_PANEL_REVIEW).success).toBe(true);
    expect(
      PanelReviewSchema.safeParse({
        ...BASE_PANEL_REVIEW,
        synthesizerProvider: "claude_code",
        singleProviderFallback: false,
      }).success,
    ).toBe(false);
    expect(
      PanelReviewSchema.safeParse({
        ...BASE_PANEL_REVIEW,
        synthesizerProvider: "claude_code",
        singleProviderFallback: true,
        members: [BASE_PANEL_REVIEW.members[0]],
      }).success,
    ).toBe(true);
    expect(
      PanelReviewSchema.safeParse({
        ...BASE_PANEL_REVIEW,
        members: [
          BASE_PANEL_REVIEW.members[0],
          { ...BASE_PANEL_REVIEW.members[0], memberId: "pm:dupmod" },
        ],
      }).success,
    ).toBe(false);
    expect(
      PanelReviewSchema.safeParse({ ...BASE_PANEL_REVIEW, divergences: [] }).success,
    ).toBe(false);
  });
});

describe("Segment 7 panel divergence decision invariants", () => {
  it("rejects duplicate divergence decisions and unresolved output, accepts resolved output", () => {
    expect(
      DecidePanelDivergencesInputSchema.safeParse({
        workGroupId: "m1:wg-109",
        panelReviewId: "pnl:0194b8c2a1f0",
        decisions: [
          { divergenceId: "div:scope1", chosenOptionId: "fifo", ownerNote: "Use FIFO." },
          { divergenceId: "div:scope1", chosenOptionId: "priority", ownerNote: "Duplicate." },
        ],
      }).success,
    ).toBe(false);
    expect(
      DecidePanelDivergencesOutputSchema.safeParse({
        panelReview: { ...BASE_PANEL_REVIEW, status: "resolved", resolvedAt: TS },
        resultingWorkGroupState: "executing",
      }).success,
    ).toBe(false);
    expect(
      DecidePanelDivergencesOutputSchema.safeParse({
        panelReview: {
          ...BASE_PANEL_REVIEW,
          status: "resolved",
          resolvedAt: TS,
          divergences: [
            {
              ...BASE_PANEL_REVIEW.divergences[0],
              resolution: { chosenOptionId: "fifo", ownerNote: "Use FIFO.", decidedAt: TS },
            },
          ],
        },
        resultingWorkGroupState: "executing",
      }).success,
    ).toBe(true);
  });
});

describe("Segment 7 SSE board event continuity", () => {
  it("applies consecutive durable events, drops duplicates, and requests resync on gaps", () => {
    const rotatedEvent = Segment7BoardEventSchema.parse({
      kind: "liaison_session_rotated",
      seq: 5,
      serverTime: TS,
      projectId: PROJECT_ID,
      agentId: "m2:t-liaison",
      previousSessionId: "sess-1",
      nextSessionId: "sess-2",
      reason: "context_limit_approaching",
      bufferedOwnerMessageCount: 2,
    });
    expect(shouldApplySegment7BoardEvent(rotatedEvent, null)).toEqual({
      apply: false,
      nextDurableSeq: null,
      resync: true,
    });
    expect(shouldApplySegment7BoardEvent(rotatedEvent, 4)).toEqual({
      apply: true,
      nextDurableSeq: 5,
      resync: false,
    });
    expect(shouldApplySegment7BoardEvent(rotatedEvent, 5)).toEqual({
      apply: false,
      nextDurableSeq: 5,
      resync: false,
    });
    expect(shouldApplySegment7BoardEvent(rotatedEvent, 3)).toEqual({
      apply: false,
      nextDurableSeq: 3,
      resync: true,
    });
  });
});
