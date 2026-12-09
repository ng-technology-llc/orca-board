import type { Identity } from "../shared/identity.ts";
import type { ProcedureAccess } from "../api-definition/procedure.ts";
import {
  REPORT_KIND_ALLOWED_ROLES,
  canRoleSubmitReportKind,
  type RoleReportKind,
} from "../work-groups/role-communications.ts";
import type { MachineAccountKind } from "../roles/roles.ts";
import type { RoleKind } from "../shared/vocabulary.ts";

export { REPORT_KIND_ALLOWED_ROLES, canRoleSubmitReportKind };

/**
 * Contract-level authorization and isolation invariants (ADR 0010, ADR 0018, ADR 0020):
 * - Role credentials can never invoke owner-only endpoints.
 * - Role credentials can never spawn terminals, send input, or run commands on
 *   the owner account machine (`owner_account`).
 * - Panel reviewers cannot read peer panel opinions; verifiers cannot read
 *   prior rework debates; work-group roles cannot read sibling work groups.
 */
export const ROLE_ISOLATION_POLICY = {
  roleCannotCallOwnerOnlyProcedures: true,
  roleCannotTouchOwnerAccountMachine: true,
  roleCannotSpawnOrStopRoles: true,
  roleCannotApprovePlanOrScope: true,
  roleCannotAnswerOwnerQuestions: true,
  roleCannotDecidePanelDivergences: true,
  roleCannotQueryOwnerQuotaPool: true,
  panelReviewerCannotReadPeerOpinions: true,
  verifierCannotReadHistoryDebates: true,
  ownerAccountErrorCode: "OWNER_MACHINE_FORBIDDEN_FOR_ROLE",
} as const;

export const REPORT_KIND_REQUIRED_SCOPE = {
  plan_submitted: "bound_issue",
  blind_review_completed: "bound_issue",
  plan_briefing_submitted: "bound_project",
  acceptance_tests_staged: "bound_issue",
  worker_completed: "bound_issue",
  verification_completed: "bound_issue",
  audit_completed: "bound_issue",
  diagnosis_completed: "bound_issue",
  panel_review_submitted: "bound_issue",
  panel_synthesis_submitted: "bound_issue",
  final_delivery_reported: "bound_project",
} as const satisfies Readonly<
  Record<RoleReportKind, "bound_project" | "bound_issue">
>;

/**
 * Once recorded, sealed reports cannot be overwritten (409 REPORT_ALREADY_SEALED)
 * to preserve verifier baseline test manifests and independent panel records.
 */
export const IMMUTABLE_SEALED_REPORT_KINDS = [
  "acceptance_tests_staged",
  "panel_review_submitted",
  "panel_synthesis_submitted",
  "final_delivery_reported",
] as const satisfies readonly RoleReportKind[];

export const SCOPE_FROZEN_BLOCKED_REPORT_KINDS = [
  "plan_submitted",
] as const satisfies readonly RoleReportKind[];

export const WORK_GROUP_LIST_ALLOWED_ROLES = [
  "liaison",
] as const satisfies readonly [RoleKind, ...RoleKind[]];

export const ROLES_LIST_ALLOWED_ROLES = [
  "liaison",
  "planner",
  "auditor",
  "diagnostician",
] as const satisfies readonly [RoleKind, ...RoleKind[]];

export const ROLE_REPORTS_LIST_ALLOWED_ROLES = [
  "liaison",
  "planner",
  "auditor",
  "plan_reviewer",
  "diagnostician",
  "panel_synthesizer",
] as const satisfies readonly [RoleKind, ...RoleKind[]];

export const PANEL_REVIEW_GET_ALLOWED_ROLES = [
  "liaison",
  "planner",
  "auditor",
  "diagnostician",
  "panel_synthesizer",
] as const satisfies readonly [RoleKind, ...RoleKind[]];

export const QUESTION_ASK_ALLOWED_ROLES = [
  "liaison",
  "planner",
  "auditor",
  "diagnostician",
] as const satisfies readonly [RoleKind, ...RoleKind[]];

export const SEGMENT7_OWNER_ONLY_ACCESS = {
  auth: "bearer",
  allowedIdentities: ["owner"],
} as const;

export const SEGMENT7_WORK_GROUP_READ_ACCESS = {
  auth: "bearer",
  allowedIdentities: ["owner", "role"],
} as const;

export const SEGMENT7_WORK_GROUP_READ_SCOPE = {
  owner: "all",
  role: "bound_work_group",
} as const;

export const SEGMENT7_BOUND_PROJECT_READ_SCOPE = {
  owner: "all",
  role: "bound_project",
} as const;

export function canIdentityCallProcedureAccess(
  identity: Identity,
  access: ProcedureAccess,
): boolean {
  if (access.auth !== "bearer") {
    return false;
  }
  if (!access.allowedIdentities.includes(identity.kind)) {
    return false;
  }
  if (identity.kind === "role" && access.allowedRoles !== undefined) {
    return access.allowedRoles.includes(identity.role);
  }
  return true;
}

export function canIdentityTouchMachineAccount(
  identity: Identity,
  accountKind: MachineAccountKind,
): boolean {
  if (accountKind === "owner_account") {
    return identity.kind === "owner";
  }
  return true;
}

export function canRoleReadReportKind(
  role: RoleKind,
  kind: RoleReportKind,
): boolean {
  const listAllowed: readonly RoleKind[] = ROLE_REPORTS_LIST_ALLOWED_ROLES;
  if (!listAllowed.includes(role)) {
    return false;
  }
  if (role === "plan_reviewer") {
    return kind === "plan_submitted";
  }
  if (kind === "panel_review_submitted") {
    return role === "liaison" || role === "panel_synthesizer" || role === "diagnostician";
  }
  return true;
}

export interface ScopedWorkGroupTarget {
  readonly projectId: string;
  readonly workGroupId?: string | null | undefined;
  readonly issueNumber?: number | null | undefined;
}

export function canIdentityAccessWorkGroupResource(
  identity: Identity,
  target: ScopedWorkGroupTarget,
  roleScope: "bound_project" | "bound_work_group" | "bound_issue",
): boolean {
  if (identity.kind === "owner") {
    return true;
  }
  if (identity.kind !== "role") {
    return false;
  }
  if (identity.projectId !== target.projectId) {
    return false;
  }
  if (roleScope === "bound_project" || identity.role === "liaison") {
    return true;
  }
  if (target.workGroupId !== identity.workGroupId) {
    return false;
  }
  if (roleScope === "bound_issue") {
    return target.issueNumber === identity.issueNumber;
  }
  return true;
}

export function canRoleIdentitySubmitReport(
  identity: Identity,
  kind: RoleReportKind,
  target: {
    readonly projectId: string;
    readonly workGroupId: string;
    readonly issueNumber: number;
  },
): boolean {
  if (identity.kind !== "role" || !canRoleSubmitReportKind(identity.role, kind)) {
    return false;
  }
  if (
    kind === "panel_review_submitted" &&
    identity.roleInstanceId === undefined
  ) {
    return false;
  }
  return canIdentityAccessWorkGroupResource(
    identity,
    target,
    REPORT_KIND_REQUIRED_SCOPE[kind],
  );
}

export function canRoleIdentityAskQuestion(
  identity: Identity,
  target: ScopedWorkGroupTarget,
): boolean {
  const allowed: readonly RoleKind[] = QUESTION_ASK_ALLOWED_ROLES;
  if (identity.kind !== "role" || !allowed.includes(identity.role)) {
    return false;
  }
  if (identity.role === "liaison") {
    return identity.projectId === target.projectId;
  }
  return canIdentityAccessWorkGroupResource(identity, target, "bound_issue");
}
