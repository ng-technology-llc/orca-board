import type { HubTriggerEvent, SubTaskState, WorkGroupTrack } from "@orca-board/contract";
import type { HubRuleLayer } from "../../../adapters/sqlite-hub-types.ts";
import type { HubTransitionRule } from "../hub-types.ts";
import { ruleMatchesTrack } from "../rule-tracks/rule-track-types.ts";

const WORKER_COMPLETABLE_SUB_TASK_STATES: ReadonlySet<SubTaskState> = new Set([
  "working",
  "rework_required",
]);

const COMMIT_SCOPED_FACT_EVENTS: ReadonlySet<HubTriggerEvent> = new Set([
  "ci_passed",
  "ci_failed",
  "verification_passed",
  "verification_rejected",
  "pr_merged",
]);

export function isWorkerCompletableSubTaskState(state: SubTaskState): boolean {
  return WORKER_COMPLETABLE_SUB_TASK_STATES.has(state);
}

export function isCommitScopedFactEvent(triggerEvent: HubTriggerEvent): boolean {
  return COMMIT_SCOPED_FACT_EVENTS.has(triggerEvent);
}

export function factCategoryForEvent(triggerEvent: HubTriggerEvent): string {
  if (triggerEvent === "ci_passed" || triggerEvent === "ci_failed") return "ci_result";
  if (triggerEvent === "pr_merged") return "pr_merge";
  return triggerEvent;
}

export function extractShaFromEvent(
  subjectKey: string,
  payload: Readonly<Record<string, unknown>>,
): string | null {
  const fromHeadSha = payload["headSha"];
  if (typeof fromHeadSha === "string" && fromHeadSha.length > 0) return fromHeadSha;
  const fromCommitSha = payload["commitSha"];
  if (typeof fromCommitSha === "string" && fromCommitSha.length > 0) return fromCommitSha;
  const colonIdx = subjectKey.indexOf(":");
  if (colonIdx > 0 && colonIdx + 1 < subjectKey.length) {
    const tail = subjectKey.slice(colonIdx + 1);
    return tail === "no-sha" ? null : tail;
  }
  return null;
}

export function extractPrFromEvent(
  subjectKey: string,
  payload: Readonly<Record<string, unknown>>,
): number | null {
  const fromPayload = payload["prNumber"];
  if (typeof fromPayload === "number" && Number.isInteger(fromPayload) && fromPayload >= 1) {
    return fromPayload;
  }
  const colonIdx = subjectKey.indexOf(":");
  if (colonIdx > 0) {
    const pr = Number(subjectKey.slice(0, colonIdx));
    if (Number.isInteger(pr) && pr >= 1) return pr;
  }
  return null;
}

export function extractCommitShaForFact(
  triggerEvent: HubTriggerEvent,
  subjectKey: string,
  payload: Readonly<Record<string, unknown>>,
): string {
  if (!isCommitScopedFactEvent(triggerEvent)) return "";
  return extractShaFromEvent(subjectKey, payload) ?? "";
}

export function shouldRecordKnownFact(
  rules: readonly HubTransitionRule[],
  layer: HubRuleLayer,
  triggerEvent: HubTriggerEvent,
  track?: WorkGroupTrack,
): boolean {
  const matching = rules.filter(
    (r) =>
      r.layer === layer &&
      r.triggerEvent === triggerEvent &&
      (track === undefined || ruleMatchesTrack(r, track)),
  );
  if (matching.length === 0) return false;
  if (matching.some((r) => r.recordAsKnownFact === false)) return false;
  return matching.some((r) => r.recordAsKnownFact === true);
}

export function isCommitFactMatchingHeadSha(
  triggerEvent: HubTriggerEvent,
  factCommitSha: string,
  subTaskHeadSha: string | null,
): boolean {
  if (!isCommitScopedFactEvent(triggerEvent)) return true;
  if (subTaskHeadSha === null || subTaskHeadSha.length === 0) return false;
  return factCommitSha.length > 0 && factCommitSha === subTaskHeadSha;
}
