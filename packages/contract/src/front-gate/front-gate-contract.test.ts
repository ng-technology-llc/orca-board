import { describe, expect, it } from "vitest";
import {
  ALL_AI_HINT_CODES,
  ALL_ERROR_CODES,
  FrontGateBlockedItemSchema,
  FrontGateFindingSchema,
  GITHUB_ALLOWED_ACTIONS,
  GitBranchNameSchema,
  GithubProxyInputSchema,
  ProcedureAccessSchema,
  PushCodeInputSchema,
  ResearchProxyInputSchema,
  SEGMENT6_CONTRACT_VERSION,
  canIdentityCallProcedureAccess,
  listContractProcedures,
  segment6Contract,
  shouldApplySegment6BoardEvent,
  validateContractMetadata,
  type ProcedureAccess,
  type RoleIdentity,
} from "../index.ts";

const SAMPLE_PROJECT_ID = "repo:0123456789abcdef01234567";

const SAMPLE_ROLE: RoleIdentity = {
  kind: "role",
  role: "worker",
  machineCode: "m2",
  projectId: SAMPLE_PROJECT_ID,
  workGroupId: "m2:wg-alpha",
  issueNumber: 96,
};

const SAMPLE_FP = "a".repeat(64);

function getProcedureAccess(keyPath: string): ProcedureAccess {
  const entry = listContractProcedures(segment6Contract).find(
    (e) => e.keyPath === keyPath,
  );
  const meta: unknown = entry?.procedure["~orpc"].meta;
  const rawAccess =
    typeof meta === "object" && meta !== null && "access" in meta
      ? meta.access
      : undefined;
  const parsed = ProcedureAccessSchema.parse(rawAccess);
  if (parsed.auth === "one_time_code") return parsed;
  const [firstId, ...restIds] = parsed.allowedIdentities;
  if (firstId === undefined) throw new Error("missing allowedIdentities");
  if (parsed.allowedRoles !== undefined) {
    const [firstRole, ...restRoles] = parsed.allowedRoles;
    if (firstRole === undefined) throw new Error("missing allowedRoles");
    return {
      auth: "bearer",
      allowedIdentities: [firstId, ...restIds],
      allowedRoles: [firstRole, ...restRoles],
    };
  }
  return { auth: "bearer", allowedIdentities: [firstId, ...restIds] };
}

describe("segment6Contract metadata and access policy", () => {
  it("passes validateContractMetadata and produces stable version", () => {
    expect(validateContractMetadata(segment6Contract)).toEqual([]);
    expect(SEGMENT6_CONTRACT_VERSION).toMatch(/^v1-[a-f0-9]{16}$/u);
    const paths = listContractProcedures(segment6Contract).map((p) => p.keyPath);
    expect(paths).toEqual([
      "frontGate.approveBlocked",
      "frontGate.githubProxy",
      "frontGate.listBlocked",
      "frontGate.pushCode",
      "frontGate.researchProxy",
      "isolation.getStatus",
      "isolation.runCheck",
    ]);
  });

  it("forbids roles from owner-only procedures and forbids standalone_agent from all front-gate procedures", () => {
    const listAccess = getProcedureAccess("frontGate.listBlocked");
    const approveAccess = getProcedureAccess("frontGate.approveBlocked");
    const isoStatusAccess = getProcedureAccess("isolation.getStatus");
    const isoCheckAccess = getProcedureAccess("isolation.runCheck");
    const pushAccess = getProcedureAccess("frontGate.pushCode");
    const ghAccess = getProcedureAccess("frontGate.githubProxy");
    const researchAccess = getProcedureAccess("frontGate.researchProxy");
    const standalone = { kind: "standalone_agent", machineCode: "m2", agentId: "m2:t1" } as const;
    expect(canIdentityCallProcedureAccess(SAMPLE_ROLE, listAccess)).toBe(false);
    expect(canIdentityCallProcedureAccess(SAMPLE_ROLE, approveAccess)).toBe(false);
    expect(canIdentityCallProcedureAccess(SAMPLE_ROLE, isoStatusAccess)).toBe(false);
    expect(canIdentityCallProcedureAccess(SAMPLE_ROLE, isoCheckAccess)).toBe(false);
    expect(canIdentityCallProcedureAccess({ kind: "owner" }, listAccess)).toBe(true);
    expect(canIdentityCallProcedureAccess({ kind: "owner" }, approveAccess)).toBe(true);
    expect(canIdentityCallProcedureAccess({ kind: "owner" }, isoStatusAccess)).toBe(true);
    expect(canIdentityCallProcedureAccess({ kind: "owner" }, isoCheckAccess)).toBe(true);
    expect(canIdentityCallProcedureAccess(standalone, pushAccess)).toBe(false);
    expect(canIdentityCallProcedureAccess(standalone, ghAccess)).toBe(false);
    expect(canIdentityCallProcedureAccess(standalone, researchAccess)).toBe(false);
  });

  it("registers all Segment 6 error codes and AI hints", () => {
    expect(ALL_ERROR_CODES).toContain("FRONT_GATE_APPROVAL_FORBIDDEN");
    expect(ALL_ERROR_CODES).toContain("GITHUB_ACTION_NOT_ALLOWED");
    expect(ALL_ERROR_CODES).toContain("FRONT_GATE_SCANNER_UNAVAILABLE");
    expect(ALL_AI_HINT_CODES).toContain("fix_non_approvable_finding");
    expect(ALL_AI_HINT_CODES).toContain("use_allowlisted_github_action");
  });
});

describe("segment6 findings and blocked item invariants", () => {
  it("never permits secret or non-approvable git categories to be marked allowable", () => {
    expect(
      FrontGateFindingSchema.safeParse({
        category: "secret",
        location: "commit:1234567:src/a.ts:10",
        allowable: true,
      }).success,
    ).toBe(false);

    expect(
      FrontGateFindingSchema.safeParse({
        category: "git_disallowed_ref",
        location: "refs/tags/v1",
        allowable: true,
      }).success,
    ).toBe(false);

    expect(
      FrontGateFindingSchema.safeParse({
        category: "private_word",
        location: "body",
        allowable: true,
      }).success,
    ).toBe(true);
  });
});

describe("segment6 blocked item invariants", () => {
  it("enforces blocked item approvability and consumed consistency", () => {
    const baseItem = {
      id: "fgb:abc12345",
      createdAt: "2026-12-07T12:00:00.000Z",
      channel: "github_write",
      action: "issue_comment",
      projectId: SAMPLE_PROJECT_ID,
      actorKind: "role",
      actorLabel: "role:worker",
      targetSummary: "org/repo#96",
      contentFingerprint: SAMPLE_FP,
      allowable: false,
      findings: [{ category: "secret", location: "body", allowable: false }],
    } as const;

    expect(
      FrontGateBlockedItemSchema.safeParse({
        ...baseItem,
        status: "pending",
        approvedAt: null,
        approvedBy: null,
        consumedAt: null,
      }).success,
    ).toBe(true);

    expect(
      FrontGateBlockedItemSchema.safeParse({
        ...baseItem,
        status: "approved",
        approvedAt: "2026-12-07T12:01:00.000Z",
        approvedBy: "owner",
        consumedAt: null,
      }).success,
    ).toBe(false);

    expect(
      FrontGateBlockedItemSchema.safeParse({
        ...baseItem,
        allowable: true,
        findings: [{ category: "private_word", location: "body", allowable: true }],
        status: "consumed",
        approvedAt: "2026-12-07T12:01:00.000Z",
        approvedBy: "owner",
        consumedAt: "2026-12-07T12:02:00.000Z",
      }).success,
    ).toBe(true);
  });
});

describe("segment6 proxy inputs and SSE events", () => {
  it("restricts GitHub proxy operations strictly to allowlist", () => {
    expect(GITHUB_ALLOWED_ACTIONS).not.toContain("pr_merge");
    expect(GITHUB_ALLOWED_ACTIONS).not.toContain("gist_create");
    expect(GITHUB_ALLOWED_ACTIONS).not.toContain("release_create");
    expect(GITHUB_ALLOWED_ACTIONS).not.toContain("workflow_dispatch");

    expect(
      GithubProxyInputSchema.safeParse({
        projectId: SAMPLE_PROJECT_ID,
        operation: { action: "issue_comment", issueNumber: 96, body: "summary" },
      }).success,
    ).toBe(true);

    expect(
      GithubProxyInputSchema.safeParse({
        projectId: SAMPLE_PROJECT_ID,
        operation: { action: "pr_merge", prNumber: 10 },
      }).success,
    ).toBe(false);
  });
});

describe("segment6 branch, label, and SSE schemas", () => {
  it("validates git branch names, labels, pushCode, researchProxy, and SSE events", () => {
    expect(GitBranchNameSchema.safeParse("feat/96-front-gate").success).toBe(true);
    expect(GitBranchNameSchema.safeParse("refs/tags/v1").success).toBe(false);
    expect(GitBranchNameSchema.safeParse("-leading-dash").success).toBe(false);
    expect(GitBranchNameSchema.safeParse("HEAD").success).toBe(false);
    expect(GitBranchNameSchema.safeParse("@").success).toBe(false);
    expect(GitBranchNameSchema.safeParse(".hidden").success).toBe(false);
    expect(GitBranchNameSchema.safeParse("feat/.hidden").success).toBe(false);
    expect(GitBranchNameSchema.safeParse("a.lock/b").success).toBe(false);
    expect(
      GithubProxyInputSchema.safeParse({
        projectId: SAMPLE_PROJECT_ID,
        operation: { action: "issue_edit", issueNumber: 96, removeLabels: [".."] },
      }).success,
    ).toBe(false);
    expect(
      GithubProxyInputSchema.safeParse({
        projectId: SAMPLE_PROJECT_ID,
        operation: { action: "issue_edit", issueNumber: 96, removeLabels: ["."] },
      }).success,
    ).toBe(false);
    expect(
      GithubProxyInputSchema.safeParse({
        projectId: SAMPLE_PROJECT_ID,
        operation: { action: "issue_edit", issueNumber: 96, removeLabels: ["a/b"] },
      }).success,
    ).toBe(false);
    expect(GitBranchNameSchema.safeParse("a..b").success).toBe(false);

    expect(
      PushCodeInputSchema.safeParse({
        projectId: SAMPLE_PROJECT_ID,
        branch: "feat/96-front-gate",
        source: { kind: "machine_repo", machineCode: "m2", repoPath: "/srv/repo" },
      }).success,
    ).toBe(true);

    expect(
      ResearchProxyInputSchema.safeParse({
        action: "create",
        content: "# Research note",
        visibility: "PROTECTED",
      }).success,
    ).toBe(true);

    expect(
      shouldApplySegment6BoardEvent(
        {
          kind: "front_gate_changed",
          seq: 5,
          serverTime: "2026-12-07T12:00:00.000Z",
          pendingCount: 1,
          changeKind: "blocked",
          blockId: "fgb:abc12345",
        },
        5,
      ),
    ).toEqual({ apply: true, nextDurableSeq: 5, resync: false });
  });
});
