import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  ACCOUNT_USAGE_STATUSES,
  ALL_AI_HINT_CODES,
  ALL_ERROR_CODES,
  ALL_SEGMENT7_EVENT_KINDS,
  AUDIT_ROOT_CAUSE_SCOPES,
  BLIND_REVIEW_STATUSES,
  CIRCUIT_BREAKER_REASONS,
  HUB_ALERT_KINDS,
  HUB_ALERT_SEVERITIES,
  HUB_TRIGGER_EVENTS,
  MACHINE_ACCOUNT_KINDS,
  MODEL_VERIFICATION_STATUSES,
  PANEL_MEMBER_STATUSES,
  PANEL_REVIEW_STATUSES,
  PLAN_DECISIONS,
  POOL_LIMIT_REASONS,
  QUOTA_POOL_KINDS,
  QUOTA_PROBE_ERROR_CODES,
  QUOTA_PROVIDERS,
  QUOTA_WINDOW_KINDS,
  REPORT_KIND_ALLOWED_ROLES,
  ROLE_HANDOFF_REASONS,
  ROLE_ISOLATION_MODES,
  ROLE_ISOLATION_POLICY,
  ROLE_KINDS,
  ROLE_LIFECYCLE_STATES,
  ROLE_QUESTION_STATUSES,
  ROLE_REPORT_KINDS,
  ROLE_STOP_REASONS,
  SCOPE_CHANGE_DECISIONS,
  SCOPE_CHANGE_REQUESTERS,
  SEGMENT7_COMMON_SCHEMAS,
  SEGMENT7_CONTRACT_VERSION,
  SUB_TASK_STATES,
  WAKE_RULE_COALESCE_KEYS,
  WORK_GROUP_STATES,
  WORK_GROUP_TRACKS,
  canIdentityAccessWorkGroupResource,
  canIdentityCallProcedureAccess,
  canIdentityTouchMachineAccount,
  canRoleIdentityAskQuestion,
  canRoleIdentitySubmitReport,
  canRoleReadReportKind,
  canRoleSubmitReportKind,
  computeContractVersion,
  contract,
  defineProcedure,
  deriveRemoteProjectId,
  listContractProcedures,
  segment2Contract,
  segment3Contract,
  segment7Contract,
  validateContractMetadata,
  type AnyContractRouter,
  type Identity,
  type RoleKind,
} from "./index.ts";

const PROJECT_A =
  deriveRemoteProjectId("https://github.com/ng-technology-llc/orca-board.git") ??
  "";
const PROJECT_B =
  deriveRemoteProjectId("https://github.com/ng-technology-llc/other-repo.git") ??
  "";

function makeRoleIdentity(role: RoleKind, projectId = PROJECT_A): Identity {
  if (role === "liaison") {
    return {
      kind: "role",
      role: "liaison",
      machineCode: "m2",
      projectId,
      workGroupId: null,
      issueNumber: null,
    };
  }
  return {
    kind: "role",
    role,
    machineCode: "m2",
    projectId,
    workGroupId: "m1:wg-109",
    issueNumber: 109,
  };
}

const EXPECTED_SEGMENT7_PROCEDURES = [
  "liaison.deleteNote",
  "liaison.getDossier",
  "liaison.upsertNote",
  "panelReviews.decideDivergences",
  "panelReviews.get",
  "quota.list",
  "roleQuestions.answer",
  "roleQuestions.ask",
  "roleQuestions.list",
  "roleReports.list",
  "roleReports.submit",
  "roles.list",
  "roles.spawn",
  "roles.stop",
  "workGroups.createFastTrack",
  "workGroups.decideMerge",
  "workGroups.decidePlan",
  "workGroups.decideScopeChange",
  "workGroups.get",
  "workGroups.getAccounting",
  "workGroups.getMergePolicy",
  "workGroups.list",
  "workGroups.listAccounting",
  "workGroups.recordPostMergeIssue",
  "workGroups.requestScopeChange",
  "workGroups.setMergePolicy",
] as const;

describe("Segment 7 sub-contract procedures and combined router validation", () => {
  it("exports all Segment 7 procedures with valid metadata and integrates cleanly with Segments 1+2+3", () => {
    expect(listContractProcedures(segment7Contract).map((e) => e.keyPath)).toEqual(
      EXPECTED_SEGMENT7_PROCEDURES,
    );
    expect(SEGMENT7_CONTRACT_VERSION).toMatch(/^v1-[0-9a-f]{16}$/u);
    expect(validateContractMetadata(segment7Contract)).toEqual([]);
    expect(Object.keys(SEGMENT7_COMMON_SCHEMAS).length).toBeGreaterThanOrEqual(40);

    const combinedTargetRouter: AnyContractRouter = {
      agents: { ...contract.agents, ...segment3Contract.agents },
      conversations: segment3Contract.conversations,
      terminals: segment3Contract.terminals,
      events: contract.events,
      ...segment2Contract,
      ...segment7Contract,
    };
    expect(validateContractMetadata(combinedTargetRouter)).toEqual([]);
    expect(computeContractVersion(combinedTargetRouter)).toMatch(/^v1-[0-9a-f]{16}$/u);

    const badEmptyScope: AnyContractRouter = {
      emptyScope: defineProcedure({
        method: "GET",
        path: "/empty-scope",
        summary: "Bad empty scope",
        description: "Missing all scope fields",
        tags: ["roles"],
        access: { auth: "bearer", allowedIdentities: ["role"] },
        scope: {},
        cli: { exposeToAiCli: true },
      }).output(z.strictObject({})),
    };
    expect(
      validateContractMetadata(badEmptyScope).some((v) =>
        v.message.includes("invalid scope"),
      ),
    ).toBe(true);
  });
});

describe("Segment 7 owner-only and machine isolation guards", () => {
  it("blocks every role and standalone_agent credential from owner-only endpoints and owner account machine", () => {
    const owner: Identity = { kind: "owner" };
    const standalone: Identity = {
      kind: "standalone_agent",
      machineCode: "m2",
      agentId: "m2:t-standalone",
    };
    const allNonOwners: readonly Identity[] = [
      ...ROLE_KINDS.map((role) => makeRoleIdentity(role)),
      standalone,
    ];
    const ownerOnlyProcs = [
      segment7Contract.workGroups.createFastTrack,
      segment7Contract.workGroups.decideMerge,
      segment7Contract.workGroups.decidePlan,
      segment7Contract.workGroups.decideScopeChange,
      segment7Contract.workGroups.getAccounting,
      segment7Contract.workGroups.getMergePolicy,
      segment7Contract.workGroups.listAccounting,
      segment7Contract.workGroups.recordPostMergeIssue,
      segment7Contract.workGroups.setMergePolicy,
      segment7Contract.roles.spawn,
      segment7Contract.roles.stop,
      segment7Contract.roleQuestions.answer,
      segment7Contract.quota.list,
      segment7Contract.panelReviews.decideDivergences,
    ];
    for (const proc of ownerOnlyProcs) {
      const access = proc["~orpc"].meta.access;
      expect(proc["~orpc"].meta.cli).toEqual({ exposeToAiCli: false });
      expect(access).toEqual({ auth: "bearer", allowedIdentities: ["owner"] });
      expect(access !== undefined && canIdentityCallProcedureAccess(owner, access)).toBe(true);
      for (const caller of allNonOwners) {
        expect(access !== undefined && canIdentityCallProcedureAccess(caller, access)).toBe(false);
      }
    }
    expect(ROLE_ISOLATION_POLICY.roleCannotTouchOwnerAccountMachine).toBe(true);
    expect(canIdentityTouchMachineAccount(owner, "owner_account")).toBe(true);
    expect(canIdentityTouchMachineAccount(owner, "ai_account")).toBe(true);
    for (const caller of allNonOwners) {
      expect(canIdentityTouchMachineAccount(caller, "owner_account")).toBe(false);
      expect(canIdentityTouchMachineAccount(caller, "ai_account")).toBe(true);
    }
  });
});

describe("Segment 7 role-specific endpoints, report scoping, and isolation", () => {
  it("enforces bound_issue report submission, question scoping, and report-read isolation", () => {
    const worker = makeRoleIdentity("worker");
    const planner = makeRoleIdentity("planner");
    const liaison = makeRoleIdentity("liaison");
    const verifier = makeRoleIdentity("verifier");
    const panelReviewer = makeRoleIdentity("panel_reviewer");
    const otherProjectWorker = makeRoleIdentity("worker", PROJECT_B);
    const sameIssue = { projectId: PROJECT_A, workGroupId: "m1:wg-109", issueNumber: 109 };
    const otherIssue = { projectId: PROJECT_A, workGroupId: "m1:wg-109", issueNumber: 110 };

    expect(canRoleReadReportKind("panel_reviewer", "panel_review_submitted")).toBe(false);
    expect(canRoleReadReportKind("verifier", "worker_completed")).toBe(false);
    expect(canRoleReadReportKind("panel_synthesizer", "panel_review_submitted")).toBe(true);
    expect(canRoleIdentitySubmitReport(worker, "worker_completed", sameIssue)).toBe(true);
    expect(canRoleIdentitySubmitReport(worker, "worker_completed", otherIssue)).toBe(false);
    expect(canRoleIdentitySubmitReport(verifier, "acceptance_tests_staged", otherIssue)).toBe(false);
    expect(
      canRoleIdentityAskQuestion(planner, { projectId: PROJECT_A, workGroupId: "m1:wg-999", issueNumber: 109 }),
    ).toBe(false);
    expect(
      canRoleIdentityAskQuestion(liaison, { projectId: PROJECT_A, workGroupId: null, issueNumber: null }),
    ).toBe(true);
    expect(canIdentityAccessWorkGroupResource(otherProjectWorker, sameIssue, "bound_project")).toBe(false);
    for (const kind of ROLE_REPORT_KINDS) {
      const allowed: readonly RoleKind[] = REPORT_KIND_ALLOWED_ROLES[kind];
      for (const role of ROLE_KINDS) {
        expect(canRoleSubmitReportKind(role, kind)).toBe(allowed.includes(role));
      }
    }
    const panelAccess = segment7Contract.panelReviews.get["~orpc"].meta.access;
    expect(panelAccess !== undefined && canIdentityCallProcedureAccess(panelReviewer, panelAccess)).toBe(false);
  });
});

describe("Segment 7 GLOSSARY.md alignment", () => {
  it("avoids all GLOSSARY.md forbidden terms across Segment 7 enums, paths, tags, and error codes", async () => {
    const glossaryPath = resolve(import.meta.dirname, "../../../GLOSSARY.md");
    const raw = await readFile(glossaryPath, "utf8");
    const avoidTerms = new Set(
      [...raw.matchAll(/^_别说_：(.+)$/gmu)].flatMap((m) =>
        (m[1] ?? "")
          .split(/[、，,]/u)
          .map((item) => item.trim().toLowerCase())
          .filter((item) => /^[a-z0-9_-]+$/u.test(item)),
      ),
    );
    const tokens = [
      ...ROLE_KINDS,
      ...WORK_GROUP_TRACKS,
      ...WORK_GROUP_STATES,
      ...SUB_TASK_STATES,
      ...PLAN_DECISIONS,
      ...SCOPE_CHANGE_DECISIONS,
      ...BLIND_REVIEW_STATUSES,
      ...HUB_ALERT_KINDS,
      ...HUB_ALERT_SEVERITIES,
      ...CIRCUIT_BREAKER_REASONS,
      ...HUB_TRIGGER_EVENTS,
      ...WAKE_RULE_COALESCE_KEYS,
      ...SCOPE_CHANGE_REQUESTERS,
      ...POOL_LIMIT_REASONS,
      ...QUOTA_PROBE_ERROR_CODES,
      ...ROLE_ISOLATION_MODES,
      ...MACHINE_ACCOUNT_KINDS,
      ...MODEL_VERIFICATION_STATUSES,
      ...ROLE_LIFECYCLE_STATES,
      ...ROLE_HANDOFF_REASONS,
      ...ROLE_STOP_REASONS,
      ...QUOTA_PROVIDERS,
      ...QUOTA_POOL_KINDS,
      ...QUOTA_WINDOW_KINDS,
      ...ACCOUNT_USAGE_STATUSES,
      ...PANEL_REVIEW_STATUSES,
      ...PANEL_MEMBER_STATUSES,
      ...ROLE_QUESTION_STATUSES,
      ...AUDIT_ROOT_CAUSE_SCOPES,
      ...ROLE_REPORT_KINDS,
      ...ALL_SEGMENT7_EVENT_KINDS,
      ...ALL_ERROR_CODES,
      ...ALL_AI_HINT_CODES,
      ...listContractProcedures(segment7Contract).flatMap((entry) => [
        ...entry.keyPath.split("."),
        ...(entry.procedure["~orpc"].route.path ?? "").split("/"),
        ...(entry.procedure["~orpc"].route.tags ?? []),
      ]),
    ]
      .map((t) => t.toLowerCase())
      .filter((t) => t.length > 0);

    for (const token of tokens) {
      expect(avoidTerms.has(token), `forbidden glossary term: ${token}`).toBe(false);
    }
  });
});
