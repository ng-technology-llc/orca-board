import type { StoredHubAlarm } from "../../adapters/sqlite-hub-types.ts";
import type { HubStuckFactSnapshot, HubStuckFactVerdict } from "./hub-types.ts";

/**
 * Pure objective 4-fact stuck evaluator (ADR 0007 & ADR 0021).
 * - `process_gone`: process exited or missing
 * - `waiting`: agent is blocked waiting on owner approval/answer (Segment 5) -> pause alarm, never fire stuck
 * - `not_working`: idle / new_reply / error / no_status
 * - `active_progress`: working and at least one of status-change time, screen hash, or conversation write moved
 * - `suspected_stuck`: working, process alive, and none of the facts moved within alarm duration
 */
export function evaluateStuckFacts(
  alarm: StoredHubAlarm,
  facts: HubStuckFactSnapshot,
  nowMs: number,
): HubStuckFactVerdict {
  if (!facts.processAlive || facts.status === "missing") return "process_gone";
  if (facts.status === "waiting") return "waiting";
  if (facts.status !== "working") return "not_working";

  const thresholdMs = nowMs - alarm.durationMs;
  const statusMoved =
    facts.statusChangedAtMs !== null &&
    (facts.statusChangedAtMs > thresholdMs ||
      (alarm.baselineStatusChangedMs !== null &&
        facts.statusChangedAtMs > alarm.baselineStatusChangedMs));
  const screenMoved =
    alarm.baselineScreenDigest !== null &&
    facts.screenDigest !== null &&
    facts.screenDigest !== alarm.baselineScreenDigest;
  const conversationMoved =
    facts.conversationLastWriteMs !== null &&
    (facts.conversationLastWriteMs > thresholdMs ||
      (alarm.baselineConversationWriteMs !== null &&
        facts.conversationLastWriteMs > alarm.baselineConversationWriteMs));

  return statusMoved || screenMoved || conversationMoved
    ? "active_progress"
    : "suspected_stuck";
}
