import { describe, expect, it } from "vitest";
import {
  DecideScopeChangeOutputSchema,
  HubAlertSchema,
  PanelReviewSchema,
  ProviderQuotaPoolSchema,
  RoleInstanceSchema,
  ScopeChangeRequestSchema,
  StopRoleOutputSchema,
  SubmitRoleReportInputSchema,
  WorkGroupSummarySchema,
  canIdentityCallProcedureAccess,
  deriveRemoteProjectId,
  segment7Contract,
  type Identity,
  type RoleKind,
} from "../index.ts";

const TS = "2026-12-07T09:00:00Z";
const PROJECT_ID =
  deriveRemoteProjectId("https://github.com/ng-technology-llc/orca-board.git") ??
  "";

function makeRole(role: RoleKind, issueNumber = 109): Identity {
  if (role === "liaison") {
    return {
      kind: "role",
      role: "liaison",
      machineCode: "m2",
      projectId: PROJECT_ID,
      workGroupId: null,
      issueNumber: null,
    };
  }
  return {
    kind: "role",
    role,
    machineCode: "m2",
    projectId: PROJECT_ID,
    workGroupId: "m1:wg-109",
    issueNumber,
  };
}

describe("PR #124 review repro #1: information isolation on read endpoints", () => {
  it("blocks panel_reviewer from panelReviews.get/roleReports.list, verifier from roleReports.list, and cross-group reads", () => {
    const panelReviewer = makeRole("panel_reviewer");
    const verifier = makeRole("verifier");
    const panelAccess = segment7Contract.panelReviews.get["~orpc"].meta.access;
    const reportsAccess = segment7Contract.roleReports.list["~orpc"].meta.access;

    expect(panelAccess !== undefined && canIdentityCallProcedureAccess(panelReviewer, panelAccess)).toBe(false);
    expect(reportsAccess !== undefined && canIdentityCallProcedureAccess(panelReviewer, reportsAccess)).toBe(false);
    expect(reportsAccess !== undefined && canIdentityCallProcedureAccess(verifier, reportsAccess)).toBe(false);
    expect(segment7Contract.workGroups.get["~orpc"].meta.scope?.role).toBe("bound_work_group");
    expect(segment7Contract.roles.list["~orpc"].meta.scope?.role).toBe("bound_work_group");
    expect(segment7Contract.roleReports.list["~orpc"].meta.scope?.role).toBe("bound_work_group");
    expect(segment7Contract.panelReviews.get["~orpc"].meta.scope?.role).toBe("bound_work_group");
  });
});

describe("PR #124 review repro #2: bound_issue, server-derived panel identity, sealed reports, credential revocation", () => {
  it("enforces bound_issue on roleReports.submit, bound_work_group on roleQuestions.ask, and credentialRevoked on roles.stop", () => {
    expect(segment7Contract.roleReports.submit["~orpc"].meta.scope?.role).toBe("bound_issue");
    expect(segment7Contract.roleQuestions.ask["~orpc"].meta.scope?.role).toBe("bound_work_group");
    expect("SCOPE_FROZEN" in segment7Contract.roleReports.submit["~orpc"].errorMap).toBe(true);
    expect("REPORT_ALREADY_SEALED" in segment7Contract.roleReports.submit["~orpc"].errorMap).toBe(true);

    expect(
      SubmitRoleReportInputSchema.safeParse({
        kind: "panel_review_submitted",
        workGroupId: "m1:wg-109",
        issueNumber: 109,
        panelReviewId: "pnl:0194b8c2a1f0",
        provider: "claude_code",
        model: "claude-opus-5-5",
        recommendedIssueChanges: ["Spoofed provider"],
        findings: "Should reject caller-supplied provider/model.",
      }).success,
    ).toBe(false);

    expect(
      StopRoleOutputSchema.safeParse({
        roleInstanceId: "rol:0194b8c2a1f0",
        lifecycleState: "stopped",
        releasedSlot: true,
        stoppedAt: TS,
      }).success,
    ).toBe(false);
  });
});

describe("PR #124 review repro #3: privacy leaks in quota free text and HubAlert.params", () => {
  it("rejects free-text email/token/tilde-path in quota probeError/reason and HubAlert.params", () => {
    expect(
      ProviderQuotaPoolSchema.safeParse({
        provider: "claude_code",
        configured: true,
        activeAccountSlot: null,
        checkedAt: TS,
        probeError: "Bearer sk-ant-secret123456789 for alice@example.com in ~/.claude/creds.json",
        accounts: [],
      }).success,
    ).toBe(false);

    expect(
      HubAlertSchema.safeParse({
        alertId: "alt:0194b8c2a1f0",
        kind: "quota_exhausted",
        severity: "critical",
        projectId: PROJECT_ID,
        workGroupId: "m1:wg-109",
        issueNumber: 109,
        agentId: null,
        params: { raw: "/home/alice/.claude/token alice@example.com" },
        createdAt: TS,
        resolvedAt: null,
      }).success,
    ).toBe(false);
  });
});

const BASE_ROLE_NO_BYPASS_CAP = {
  roleInstanceId: "rol:0194b8c2a1f0",
  agentId: "m2:t-worker-1",
  terminalId: "m2:t-worker-1",
  machineCode: "m2",
  isolationMode: "ai_account",
  projectId: PROJECT_ID,
  role: "worker",
  workGroupId: "m1:wg-109",
  issueNumber: 109,
  provider: "agy",
  configuredModel: "gemini-4-neon",
  verifiedModel: "gemini-4-neon",
  modelVerificationStatus: "matched",
  accountSlot: 13,
  singleProviderFallback: false,
  lifecycleState: "running",
  wakeCount: 1,
  maxWakeCount: 20,
  bypassTurnCount: 0,
  startedAt: TS,
  stoppedAt: null,
};

const FAST_TRACK_WITH_PANEL = {
  workGroupId: "m1:wg-109",
  projectId: PROJECT_ID,
  issueNumber: 109,
  title: "Fast track cannot have panel review",
  track: "fast_track",
  escalatedFromFastTrack: false,
  state: "executing",
  planRevision: null,
  scopeRevision: null,
  subTaskCounts: { total: 1, merged: 0, active: 1, halted: 0 },
  auditRound: 0,
  maxAuditRounds: 2,
  reworkCount: 0,
  maxReworkCount: 2,
  tokenBudget: {
    limitTokens: 1000,
    usedTokens: 0,
    estimatedTokens: 0,
    cachedReadTokens: 0,
    exceeded: false,
  },
  panelReview: {
    panelReviewId: "pnl:0194b8c2a1f0",
    status: "collecting",
    consensusCount: 0,
    unresolvedDivergenceCount: 0,
  },
  hasPendingOwnerAction: false,
  updatedAt: TS,
};

const SINGLE_MEMBER_PANEL = {
  panelReviewId: "pnl:0194b8c2a1f0",
  workGroupId: "m1:wg-109",
  issueNumber: 109,
  triggeredByAuditRound: 2,
  rootCauseScope: "plan_or_issue",
  status: "collecting",
  plannerProvider: "claude_code",
  synthesizerProvider: "agy",
  singleProviderFallback: false,
  members: [
    {
      memberId: "pm:only1",
      provider: "claude_code",
      model: "claude-opus-5-5",
      status: "submitted",
      summary: "Single member must be rejected when multi-provider available.",
      recommendedIssueChanges: [],
      submittedAt: TS,
    },
  ],
  consensusItems: [],
  divergences: [],
  createdAt: TS,
  resolvedAt: null,
};

describe("PR #124 review repro #4 & #5: limits, scope/panel closure, and spawn errors", () => {
  it("requires maxBypassTurnCount and closes scope, panel, and spawn error invariants", () => {
    expect(RoleInstanceSchema.safeParse(BASE_ROLE_NO_BYPASS_CAP).success).toBe(false);
    expect(
      DecideScopeChangeOutputSchema.safeParse({
        workGroupId: "m1:wg-109",
        request: {
          requestId: "scr:0194b8c2a1f0",
          baseScopeRevision: 1,
          requestedBy: "planner",
          addedPaths: ["src/a.ts"],
          removedPaths: [],
          rationale: "Pending status must be rejected in decision output.",
          status: "pending",
          requestedAt: TS,
          decidedAt: null,
        },
        frozenScope: {
          scopeRevision: 1,
          planRevision: 1,
          allowedPaths: ["src/a.ts"],
          frozenAt: TS,
          approvedByOwner: true,
          locked: true,
          queuedBehindWorkGroupIds: [],
        },
      }).success,
    ).toBe(false);
    expect(
      ScopeChangeRequestSchema.safeParse({
        requestId: "scr:0194b8c2a1f0",
        baseScopeRevision: 1,
        requestedBy: "worker",
        addedPaths: ["src/a.ts"],
        removedPaths: [],
        rationale: "Worker must not request scope change.",
        status: "approved",
        requestedAt: TS,
        decidedAt: null,
      }).success,
    ).toBe(false);
    expect(WorkGroupSummarySchema.safeParse(FAST_TRACK_WITH_PANEL).success).toBe(false);
    expect(PanelReviewSchema.safeParse(SINGLE_MEMBER_PANEL).success).toBe(false);
    expect("SCOPE_FROZEN" in segment7Contract.workGroups.requestScopeChange["~orpc"].errorMap).toBe(false);
    expect("OWNER_MACHINE_FORBIDDEN_FOR_ROLE" in segment7Contract.roles.spawn["~orpc"].errorMap).toBe(false);
    expect("OWNER_ACCOUNT_DEGRADED_REQUIRED" in segment7Contract.roles.spawn["~orpc"].errorMap).toBe(true);
    expect("PANEL_REVIEW_ALREADY_TRIGGERED" in segment7Contract.roleReports.submit["~orpc"].errorMap).toBe(true);
  });
});
