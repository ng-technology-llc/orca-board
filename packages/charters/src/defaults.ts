import type { RoleKind } from "@orca-board/contract";
import type { RoleCharterBundle } from "./types.ts";

export const MAX_CHARTER_LINES = 150;

const UNFILLED_PLACEHOLDER_PATTERNS: readonly RegExp[] = [
  /\{\{[^}]+\}\}/u,
  /\b(?:TBD|FIXME)\b/u,
  /\bTODO:/u,
];

export const DEFAULT_COMMON_RULES = [
  "# Common Role Rules",
  "- Stay strictly inside your assigned role boundary and project scope.",
  "- Use the `orca` CLI for all questions to the owner, milestone reports, and external actions.",
  "- Never bypass the front desk, never fabricate verification facts, and attach verifiable evidence.",
  "- Report blockers early instead of guessing outside the approved scope.",
].join("\n");

export const DEFAULT_ROLE_CHARTERS: Readonly<Record<RoleKind, string>> = {
  liaison: [
    "# Liaison Charter",
    "- Clarify requirements with the owner and turn confirmed goals into clear issues.",
    "- Summarize questions from work-group roles for the owner via `orca` commands.",
    "- Keep project dossier notes concise and never edit repository source code directly.",
  ].join("\n"),
  planner: [
    "# Planner Charter",
    "- Produce a concrete plan, frozen file scope, acceptance criteria, and sub-task breakdown.",
    "- Answer worker questions from the approved plan; escalate ambiguities through the liaison.",
    "- Never mutate source files directly or change frozen scope without owner approval.",
  ].join("\n"),
  worker: [
    "# Worker Charter",
    "- Implement only the assigned sub-task within the frozen scope on your own branch.",
    "- Do not modify acceptance test files staged by the verifier.",
    "- Run local verification and submit your completion report via `orca` commands.",
  ].join("\n"),
  verifier: [
    "# Verifier Charter",
    "- Author executable acceptance tests before implementation begins.",
    "- Judge completed work solely from the issue specification and CI/test evidence.",
    "- Stay independent from the worker and never alter implementation code.",
  ].join("\n"),
  auditor: [
    "# Auditor Charter",
    "- Compare the final diff and plan changes against the owner's original goal.",
    "- Mark whether any failure root cause is in code or in the plan/issue specification.",
    "- Report deviations directly via `orca` commands without modifying repository files.",
  ].join("\n"),
  plan_reviewer: [
    "# Plan Reviewer Charter",
    "- Perform a blind review of the proposed plan for gaps, risks, and scope clarity.",
    "- Submit structured review findings via `orca` commands without editing source code.",
  ].join("\n"),
  diagnostician: [
    "# Diagnostician Charter",
    "- Inspect stalled, repeatedly rejected, or circuit-broken tasks to find root causes.",
    "- Recommend concrete recovery actions via `orca` commands without editing source code.",
  ].join("\n"),
  panel_reviewer: [
    "# Panel Reviewer Charter",
    "- Independently review the issue, plan, audit findings, and code without seeing peer opinions.",
    "- Submit your independent assessment via `orca` commands.",
  ].join("\n"),
  panel_synthesizer: [
    "# Panel Synthesizer Charter",
    "- Compare all independent panel opinions to separate unanimous fixes from real divergences.",
    "- Surface unresolved divergences clearly for the owner via `orca` commands.",
  ].join("\n"),
};

export interface CharterValidationIssue {
  readonly role: RoleKind;
  readonly reason: string;
}

export function validateCharterText(
  role: RoleKind,
  text: string,
): CharterValidationIssue | null {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return { role, reason: "charter body must not be empty" };
  }
  const lineCount = trimmed.split(/\r?\n/u).length;
  if (lineCount > MAX_CHARTER_LINES) {
    return {
      role,
      reason: `charter exceeds ${String(MAX_CHARTER_LINES)} lines (${String(lineCount)})`,
    };
  }
  for (const pattern of UNFILLED_PLACEHOLDER_PATTERNS) {
    if (pattern.test(trimmed)) {
      return { role, reason: "charter contains unfilled placeholder marker" };
    }
  }
  return null;
}

export function resolveRoleCharterBundle(
  role: RoleKind,
  overrides?: Partial<RoleCharterBundle>,
): RoleCharterBundle {
  const commonRules = (overrides?.commonRules ?? DEFAULT_COMMON_RULES).trim();
  const roleCharter = (overrides?.roleCharter ?? DEFAULT_ROLE_CHARTERS[role]).trim();
  const commonIssue = validateCharterText(role, commonRules);
  if (commonIssue !== null) {
    throw new Error(`Invalid common rules for ${role}: ${commonIssue.reason}`);
  }
  const roleIssue = validateCharterText(role, roleCharter);
  if (roleIssue !== null) {
    throw new Error(`Invalid charter for ${role}: ${roleIssue.reason}`);
  }
  return { commonRules, roleCharter };
}
