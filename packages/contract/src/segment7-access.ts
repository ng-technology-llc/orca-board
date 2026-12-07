import type { Identity } from "./identity.ts";
import type { ProcedureAccess } from "./procedure.ts";
import type { RoleReportKind } from "./segment7-communications.ts";
import type { MachineAccountKind } from "./segment7-roles.ts";
import type { RoleKind } from "./vocabulary.ts";

/**
 * Contract-level authorization and isolation invariants (ADR 0010, ADR 0018, ADR 0020):
 * - Role credentials can never invoke owner-only endpoints.
 * - Role credentials can never spawn terminals, send input, or run commands on
 *   the owner account machine (`owner_account`).
 * - Each structured role report kind is strictly bound to its permitted role(s).
 */
export const ROLE_ISOLATION_POLICY = {
  roleCannotCallOwnerOnlyProcedures: true,
  roleCannotTouchOwnerAccountMachine: true,
  roleCannotSpawnOrStopRoles: true,
  roleCannotApprovePlanOrScope: true,
  roleCannotAnswerOwnerQuestions: true,
  roleCannotDecidePanelDivergences: true,
  roleCannotQueryOwnerQuotaPool: true,
  ownerAccountErrorCode: "OWNER_MACHINE_FORBIDDEN_FOR_ROLE",
} as const;

export const REPORT_KIND_ALLOWED_ROLES = {
  plan_submitted: ["planner"],
  blind_review_completed: ["plan_reviewer"],
  acceptance_tests_staged: ["verifier"],
  worker_completed: ["worker"],
  verification_completed: ["verifier"],
  audit_completed: ["auditor"],
  diagnosis_completed: ["diagnostician"],
  panel_review_submitted: ["panel_reviewer"],
  panel_synthesis_submitted: ["panel_synthesizer"],
  final_delivery_reported: ["liaison"],
} as const satisfies Readonly<
  Record<RoleReportKind, readonly [RoleKind, ...RoleKind[]]>
>;

export const SEGMENT7_OWNER_ONLY_ACCESS = {
  auth: "bearer",
  allowedIdentities: ["owner"],
} as const;

export const SEGMENT7_BOUND_PROJECT_READ_ACCESS = {
  auth: "bearer",
  allowedIdentities: ["owner", "role"],
} as const;

export const SEGMENT7_BOUND_PROJECT_READ_SCOPE = {
  owner: "all",
  role: "bound_project",
} as const;

export const QUESTION_ASK_ALLOWED_ROLES = [
  "liaison",
  "planner",
  "auditor",
  "diagnostician",
] as const satisfies readonly [RoleKind, ...RoleKind[]];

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

/**
 * Enforces ADR 0018 machine isolation: role and standalone agent credentials
 * can NEVER touch the owner account's machine (`owner_account`).
 */
export function canIdentityTouchMachineAccount(
  identity: Identity,
  accountKind: MachineAccountKind,
): boolean {
  if (accountKind === "owner_account") {
    return identity.kind === "owner";
  }
  return true;
}

export function canRoleSubmitReportKind(
  role: RoleKind,
  kind: RoleReportKind,
): boolean {
  const allowed: readonly RoleKind[] = REPORT_KIND_ALLOWED_ROLES[kind];
  return allowed.includes(role);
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
