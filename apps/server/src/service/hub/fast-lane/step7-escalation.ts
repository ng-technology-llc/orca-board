import type { WorkGroupId } from "@orca-board/contract";
import type { FastLaneStoragePort, StoredStep7Recovery } from "../../../adapters/sqlite-fast-lane.ts";

export type Step7TriggerReason = "rework_limit" | "stuck" | "token_budget_exceeded";

export type Step7EscalationAction =
  | "restart_once"
  | "invoke_diagnostician"
  | "escalate_owner";

export interface Step7EscalationOutcome {
  readonly action: Step7EscalationAction;
  readonly state: StoredStep7Recovery;
}

/**
 * Pure + persistent ADR 0009 Step 7 recovery ladder:
 * 1) First occurrence -> restart worker once;
 * 2) Still failing/stuck/over-budget -> invoke diagnostician;
 * 3) Still unresolved -> halt and escalate to owner.
 */
export function advanceStep7Escalation(params: {
  readonly fastLaneStore: FastLaneStoragePort;
  readonly workGroupId: WorkGroupId;
  readonly issueNumber: number;
  readonly reason: Step7TriggerReason;
  readonly nowIso: string;
}): Step7EscalationOutcome {
  const prev = params.fastLaneStore.getStep7Recovery(params.workGroupId, params.issueNumber) ?? {
    workGroupId: params.workGroupId,
    issueNumber: params.issueNumber,
    restartAttempted: false,
    diagnosticianInvoked: false,
    escalatedToOwner: false,
    lastTriggerReason: null,
    updatedAt: params.nowIso,
  };

  if (!prev.restartAttempted) {
    const next = params.fastLaneStore.upsertStep7Recovery({
      ...prev,
      restartAttempted: true,
      lastTriggerReason: params.reason,
      updatedAt: params.nowIso,
    });
    return { action: "restart_once", state: next };
  }

  if (!prev.diagnosticianInvoked) {
    const next = params.fastLaneStore.upsertStep7Recovery({
      ...prev,
      diagnosticianInvoked: true,
      lastTriggerReason: params.reason,
      updatedAt: params.nowIso,
    });
    return { action: "invoke_diagnostician", state: next };
  }

  const next = params.fastLaneStore.upsertStep7Recovery({
    ...prev,
    escalatedToOwner: true,
    lastTriggerReason: params.reason,
    updatedAt: params.nowIso,
  });
  return { action: "escalate_owner", state: next };
}
