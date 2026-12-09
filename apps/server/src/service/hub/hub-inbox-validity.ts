import type { ServerLogger } from "../../adapters/logger.ts";
import type { HubInboxMessage, HubStoragePort } from "../../adapters/sqlite-hub-types.ts";
import type { HubTestSabotage } from "./hub-service-types.ts";
import type { HubTransitionRule } from "./hub-types.ts";

export interface InboxDropAuditEntry {
  readonly message: HubInboxMessage;
  readonly dropReason: string;
  readonly expectedState: string | null;
  readonly actualState: string | null;
}

type InboxMessageValidity =
  | { readonly kind: "valid" }
  | { readonly kind: "park" }
  | {
      readonly kind: "drop";
      readonly dropReason: string;
      readonly expectedState: string | null;
      readonly actualState: string | null;
    };

function evaluateWorkGroupParent(
  hubStore: HubStoragePort,
  msg: HubInboxMessage,
  expectedState: string,
  skipCircuitBreaker: boolean,
): InboxMessageValidity | null {
  if (msg.workGroupId === null) return null;
  const wg = hubStore.getWorkGroup(msg.workGroupId);
  if (wg === null) {
    return { kind: "drop", dropReason: "entity_missing", expectedState, actualState: null };
  }
  if (
    wg.state === "disbanded" ||
    wg.state === "completed" ||
    wg.state === "escalated" ||
    wg.state === "stopped_for_owner"
  ) {
    return { kind: "drop", dropReason: "work_group_disbanded", expectedState, actualState: wg.state };
  }
  if (!skipCircuitBreaker && wg.state === "halted") {
    return { kind: "park" };
  }
  return null;
}

function readLayerStateForMessage(
  hubStore: HubStoragePort,
  rule: HubTransitionRule,
  msg: HubInboxMessage,
): { readonly state: string; readonly epoch: number } | null {
  if (rule.layer === "work_group") {
    const wg = msg.workGroupId !== null ? hubStore.getWorkGroup(msg.workGroupId) : null;
    return wg !== null ? { state: wg.state, epoch: wg.stateEpoch } : null;
  }
  if (rule.layer === "sub_task") {
    const st = msg.workGroupId !== null && msg.issueNumber !== null
      ? hubStore.getSubTask(msg.workGroupId, msg.issueNumber)
      : null;
    return st !== null ? { state: st.state, epoch: st.stateEpoch } : null;
  }
  const liaison = hubStore.getLiaison(msg.projectId);
  return liaison !== null ? { state: liaison.state, epoch: liaison.stateEpoch } : null;
}

function resolveExpectedStateForMessage(
  rule: HubTransitionRule,
  msg: HubInboxMessage,
): string {
  const onCap = rule.counterGroup?.onCapReached;
  if (
    onCap !== undefined &&
    typeof onCap === "object" &&
    onCap.targetRole === msg.targetRole &&
    onCap.promptTemplateKey === msg.promptTemplateKey
  ) {
    return onCap.toState;
  }
  return rule.toState;
}

function evaluateInboxMessageValidity(params: {
  readonly hubStore: HubStoragePort;
  readonly rules: readonly HubTransitionRule[];
  readonly msg: HubInboxMessage;
  readonly skipCircuitBreaker: boolean;
}): InboxMessageValidity {
  const { hubStore, rules, msg, skipCircuitBreaker } = params;
  const rule = rules.find((r) => r.ruleId === msg.ruleId);
  if (rule === undefined) {
    return { kind: "drop", dropReason: "rule_not_found", expectedState: null, actualState: null };
  }
  const expectedState = resolveExpectedStateForMessage(rule, msg);
  const parentVerdict = evaluateWorkGroupParent(hubStore, msg, expectedState, skipCircuitBreaker);
  if (parentVerdict !== null) return parentVerdict;

  const actual = readLayerStateForMessage(hubStore, rule, msg);
  if (actual === null) {
    return { kind: "drop", dropReason: "entity_missing", expectedState, actualState: null };
  }
  if (actual.state === "halted") {
    return skipCircuitBreaker ? { kind: "valid" } : { kind: "park" };
  }
  if (actual.state !== expectedState) {
    return { kind: "drop", dropReason: "entity_state_mismatch", expectedState, actualState: actual.state };
  }
  if (actual.epoch !== msg.entityStateEpoch) {
    return {
      kind: "drop",
      dropReason: "entity_state_epoch_mismatch",
      expectedState: `${expectedState}@${String(msg.entityStateEpoch)}`,
      actualState: `${actual.state}@${String(actual.epoch)}`,
    };
  }
  return { kind: "valid" };
}

function shouldSabotageDropValid(msg: HubInboxMessage, sabotage: HubTestSabotage | undefined): boolean {
  if (sabotage?.prematureDropValidWake === true) return true;
  return sabotage?.prematureDropValidDiagWake === true && msg.triggerEvent === "alarm_fact_check_stuck";
}

function persistGroupedDropsInTx(
  hubStore: HubStoragePort,
  droppedEntries: readonly InboxDropAuditEntry[],
  nowIso: string,
): void {
  const byReason = new Map<string, string[]>();
  for (const entry of droppedEntries) {
    const list = byReason.get(entry.dropReason);
    if (list !== undefined) list.push(entry.message.messageId);
    else byReason.set(entry.dropReason, [entry.message.messageId]);
  }
  for (const [dropReason, messageIds] of byReason) {
    hubStore.dropInboxMessages({ messageIds, dropReason, droppedAtIso: nowIso });
  }
}

export function reconcilePendingInboxInTx(params: {
  readonly hubStore: HubStoragePort;
  readonly rules: readonly HubTransitionRule[];
  readonly pending: readonly HubInboxMessage[];
  readonly nowIso: string;
  readonly testSabotage?: HubTestSabotage;
}): {
  readonly valid: readonly HubInboxMessage[];
  readonly droppedEntries: readonly InboxDropAuditEntry[];
} {
  const { hubStore, rules, pending, nowIso, testSabotage } = params;
  if (testSabotage?.skipStaleWakeCheck === true) {
    return { valid: pending, droppedEntries: [] };
  }
  const skipCircuitBreaker = testSabotage?.skipCircuitBreaker === true;
  const valid: HubInboxMessage[] = [];
  const toParkIds: string[] = [];
  const droppedEntries: InboxDropAuditEntry[] = [];

  for (const msg of pending) {
    const verdict = evaluateInboxMessageValidity({ hubStore, rules, msg, skipCircuitBreaker });
    if (verdict.kind === "park") {
      toParkIds.push(msg.messageId);
    } else if (verdict.kind === "drop") {
      droppedEntries.push({
        message: msg,
        dropReason: verdict.dropReason,
        expectedState: verdict.expectedState,
        actualState: verdict.actualState,
      });
    } else if (shouldSabotageDropValid(msg, testSabotage)) {
      droppedEntries.push({
        message: msg,
        dropReason: "sabotage_premature_drop",
        expectedState: null,
        actualState: null,
      });
    } else {
      valid.push(msg);
    }
  }
  if (toParkIds.length > 0) hubStore.parkPendingInboxMessages(toParkIds);
  if (droppedEntries.length > 0) persistGroupedDropsInTx(hubStore, droppedEntries, nowIso);
  return { valid, droppedEntries };
}

export function emitDroppedInboxAuditLogs(
  logger: ServerLogger,
  droppedEntries: readonly InboxDropAuditEntry[],
  droppedAt: string,
): void {
  for (const entry of droppedEntries) {
    logger.operation("hub_inbox_message_dropped", {
      messageId: entry.message.messageId,
      lockKey: entry.message.lockKey,
      roleSlotKey: entry.message.roleSlotKey,
      ruleId: entry.message.ruleId,
      triggerEvent: entry.message.triggerEvent,
      projectId: entry.message.projectId,
      workGroupId: entry.message.workGroupId,
      issueNumber: entry.message.issueNumber,
      dropReason: entry.dropReason,
      expectedState: entry.expectedState,
      actualState: entry.actualState,
      droppedAt,
    });
  }
}
