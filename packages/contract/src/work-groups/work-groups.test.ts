import { describe, expect, it } from "vitest";
import {
  AutoMergeFactsSchema,
  DecidePlanInputSchema,
  DecidePlanOutputSchema,
  DecideScopeChangeInputSchema,
  DecideScopeChangeOutputSchema,
  FrozenScopeSchema,
  HubAlertSchema,
  RequestScopeChangeInputSchema,
  SanitizedRepoRelativePathSchema,
  ScopeChangeRequestSchema,
  ScopePatternSchema,
  WorkGroupDetailSchema,
  WorkGroupPlanSchema,
  deriveRemoteProjectId,
} from "../index.ts";

const TS = "2026-12-07T09:00:00Z";
const SHA = "0123456789abcdef0123456789abcdef01234567";
const PROJECT_ID =
  deriveRemoteProjectId("https://github.com/ng-technology-llc/orca-board.git") ??
  "";

const VALID_FROZEN_SCOPE = {
  scopeRevision: 1,
  planRevision: 2,
  allowedPaths: ["packages/contract/src/**", "docs/reference/openapi.json"],
  frozenAt: TS,
  approvedByOwner: true as const,
  locked: true,
  queuedBehindWorkGroupIds: [],
};

const VALID_PLAN = {
  planRevision: 2,
  planSummary: "Add Segment 7 work-group, role, and panel review contract schemas.",
  plannedScope: ["packages/contract/src/**"],
  subTasks: [
    {
      issueNumber: 109,
      title: "Define Segment 7 contract",
      dependsOnIssueNumbers: [],
      targetPaths: ["packages/contract/src/**"],
      isBugFix: false,
    },
  ],
  blindReviewStatus: "passed" as const,
  blindReviewSummary: "No structural gaps found.",
  ownerBriefing: {
    plainSummary: "Adds Segment 7 contracts so hub, roles, and board share one spec.",
    scenarios: [
      {
        title: "Owner approves plan and freezes scope",
        description: "Approving revision 2 locks allowedPaths and starts execution.",
      },
    ],
    submittedAt: TS,
  },
  submittedAt: TS,
};

const VALID_AUTO_MERGE_FACTS = {
  commitSha: SHA,
  ciPassed: true,
  acceptanceTestsIntact: true,
  bugReproFailedOnBase: null,
  crossProviderVerified: true,
  verifierPassed: true,
  withinFrozenScope: true,
  frontDeskPassed: true,
  preserveAuthorNoreply: true,
};

const VALID_WORK_GROUP_DETAIL = {
  summary: {
    workGroupId: "m1:wg-109",
    projectId: PROJECT_ID,
    issueNumber: 109,
    title: "Segment 7 contract",
    track: "full" as const,
    escalatedFromFastTrack: false,
    state: "executing" as const,
    planRevision: 2,
    scopeRevision: 1,
    subTaskCounts: { total: 1, merged: 0, active: 1, halted: 0 },
    auditRound: 0,
    maxAuditRounds: 2,
    reworkCount: 0,
    maxReworkCount: 2,
    tokenBudget: {
      limitTokens: 2_000_000,
      usedTokens: 120_000,
      estimatedTokens: 0,
      cachedReadTokens: 80_000,
      exceeded: false,
    },
    panelReview: null,
    hasPendingOwnerAction: false,
    updatedAt: TS,
  },
  plan: VALID_PLAN,
  frozenScope: VALID_FROZEN_SCOPE,
  pendingScopeChange: null,
  subTasks: [
    {
      issueNumber: 109,
      title: "Define Segment 7 contract",
      state: "awaiting_ci" as const,
      dependsOnIssueNumbers: [],
      isBugFix: false,
      prNumber: 120,
      reworkCount: 0,
      maxReworkCount: 2,
      workerAgentId: "m1:t-worker-1",
      verifierAgentId: null,
      autoMergeFacts: VALID_AUTO_MERGE_FACTS,
      updatedAt: TS,
    },
  ],
  roles: [],
  activeAlerts: [
    {
      alertId: "alt:0194b8c2a1f0",
      kind: "single_provider_fallback" as const,
      severity: "warning" as const,
      projectId: PROJECT_ID,
      workGroupId: "m1:wg-109",
      issueNumber: 109,
      agentId: null,
      params: { provider: "claude_code" as const, role: "verifier" as const },
      createdAt: TS,
      resolvedAt: null,
    },
  ],
  alarmDeadlineAt: "2026-12-07T10:00:00Z",
  wakeCount: 3,
  maxWakeCount: 30,
  bypassTurnCount: 0,
  maxBypassTurnCount: 5,
};

describe("Segment 7 work-group positive cases", () => {
  it("accepts valid WorkGroupDetail, plan approval, queued scope lock, and scope-change decision", () => {
    expect(WorkGroupDetailSchema.safeParse(VALID_WORK_GROUP_DETAIL).success).toBe(true);
    expect(
      DecidePlanInputSchema.safeParse({
        workGroupId: "m1:wg-109",
        expectedPlanRevision: 2,
        decision: "approve",
      }).success,
    ).toBe(true);
    expect(
      DecidePlanOutputSchema.safeParse({
        workGroupId: "m1:wg-109",
        state: "awaiting_scope_lock",
        planRevision: 2,
        decision: "approve",
        frozenScope: {
          ...VALID_FROZEN_SCOPE,
          locked: false,
          queuedBehindWorkGroupIds: ["m1:wg-108"],
        },
        scopeLockAcquired: false,
        queuedBehindWorkGroupIds: ["m1:wg-108"],
      }).success,
    ).toBe(true);
    expect(
      DecideScopeChangeInputSchema.safeParse({
        workGroupId: "m1:wg-109",
        requestId: "scr:0194b8c2a1f0",
        expectedScopeRevision: 1,
        decision: "approve",
        comment: "Approved extra i18n file.",
      }).success,
    ).toBe(true);
    expect(
      DecideScopeChangeOutputSchema.safeParse({
        workGroupId: "m1:wg-109",
        request: {
          requestId: "scr:0194b8c2a1f0",
          baseScopeRevision: 1,
          requestedBy: "planner",
          addedPaths: ["packages/i18n/**"],
          removedPaths: [],
          rationale: "Add error i18n keys.",
          status: "approved",
          requestedAt: TS,
          decidedAt: TS,
        },
        frozenScope: { ...VALID_FROZEN_SCOPE, scopeRevision: 2 },
      }).success,
    ).toBe(true);
    expect(
      SanitizedRepoRelativePathSchema.safeParse("packages/contract/src/index.ts").success,
    ).toBe(true);
  });
});

describe("Segment 7 work-group negative path cases", () => {
  it("rejects traversal, absolute, home-path, and wildcard violations in scope/file paths", () => {
    const badScopePatterns = [
      "/etc/passwd",
      "../secret.ts",
      "packages/../secrets.ts",
      "packages\\contract\\src\\index.ts",
      "/home/alice/repo/a.ts",
      "file:///Users/bob/a.ts",
      "packages/contract/src/\u0000a.ts",
      " packages/contract/src/index.ts",
    ];
    for (const pattern of badScopePatterns) {
      expect(ScopePatternSchema.safeParse(pattern).success).toBe(false);
    }
    expect(
      SanitizedRepoRelativePathSchema.safeParse("packages/contract/src/**").success,
    ).toBe(false);
  });
});

describe("Segment 7 work-group negative freeze and scope-delta cases", () => {
  it("rejects inconsistent plan-freeze outputs, empty scope deltas, and invalid detail states", () => {
    const invalidDecideApprove = {
      workGroupId: "m1:wg-109",
      state: "executing",
      planRevision: 2,
      decision: "approve",
      frozenScope: null,
      scopeLockAcquired: true,
      queuedBehindWorkGroupIds: [],
    };
    const badScopeDelta = {
      baseScopeRevision: 1,
      addedPaths: [],
      removedPaths: [],
      rationale: "Empty delta.",
    };
    expect(DecidePlanOutputSchema.safeParse(invalidDecideApprove).success).toBe(false);
    expect(
      DecidePlanOutputSchema.safeParse({
        ...invalidDecideApprove,
        decision: "request_changes",
        frozenScope: VALID_FROZEN_SCOPE,
        scopeLockAcquired: false,
      }).success,
    ).toBe(false);
    expect(
      RequestScopeChangeInputSchema.safeParse({ ...badScopeDelta, workGroupId: "m1:wg-109" }).success,
    ).toBe(false);
    expect(
      ScopeChangeRequestSchema.safeParse({
        ...badScopeDelta,
        requestId: "scr:0194b8c2a1f0",
        requestedBy: "planner",
        status: "pending",
        requestedAt: TS,
        decidedAt: null,
      }).success,
    ).toBe(false);
    expect(FrozenScopeSchema.safeParse({ ...VALID_FROZEN_SCOPE, approvedByOwner: false }).success).toBe(false);
    expect(
      WorkGroupDetailSchema.safeParse({
        ...VALID_WORK_GROUP_DETAIL,
        summary: { ...VALID_WORK_GROUP_DETAIL.summary, state: "awaiting_owner_approval", scopeRevision: null },
        plan: { ...VALID_PLAN, ownerBriefing: null },
        frozenScope: null,
      }).success,
    ).toBe(false);
    expect(
      WorkGroupDetailSchema.safeParse({
        ...VALID_WORK_GROUP_DETAIL,
        frozenScope: null,
      }).success,
    ).toBe(false);
  });
});

describe("Segment 7 work-group negative plan text, SHA, and alert cases", () => {
  it("rejects unscrubbed home paths in plan summary, malformed SHAs, and invalid alerts", () => {
    expect(
      WorkGroupPlanSchema.safeParse({
        ...VALID_PLAN,
        planSummary: "Read /home/alice/.config/orca-board/config.toml",
      }).success,
    ).toBe(false);
    expect(
      AutoMergeFactsSchema.safeParse({ ...VALID_AUTO_MERGE_FACTS, commitSha: "bad-sha" }).success,
    ).toBe(false);
    expect(
      HubAlertSchema.safeParse({
        alertId: "bad-prefix",
        kind: "model_verification_mismatch",
        severity: "critical",
        projectId: PROJECT_ID,
        workGroupId: "m1:wg-109",
        issueNumber: 109,
        agentId: null,
        params: {
          provider: "agy",
          expectedModel: "gemini-4-neon",
          actualModel: "gemini-lite",
          blacklistedAccountSlot: 13,
        },
        createdAt: TS,
        resolvedAt: null,
      }).success,
    ).toBe(false);
  });
});
