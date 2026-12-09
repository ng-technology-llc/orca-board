import {
  AgentIdSchema,
  AgentStatusSchema,
  CapabilityNameSchema,
  CircuitBreakerReasonSchema,
  HubAlertSchema,
  HubTriggerEventSchema,
  IsoTimestampSchema,
  ProjectIdSchema,
  RoleKindSchema,
  SubTaskStateSchema,
  TerminalIdSchema,
  WakeRuleIdSchema,
  WorkGroupIdSchema,
  WorkGroupStateSchema,
  WorkGroupTrackSchema,
  parseJson,
  type HubAlert,
} from "@orca-board/contract";
import { z } from "zod";
import {
  HUB_ALARM_STATES,
  HUB_EVENT_STATUSES,
  HUB_INBOX_STATUSES,
  HUB_INTERNAL_EVENTS,
  HUB_LIAISON_STATES,
  HUB_ROLE_CONFIRMED_STATES,
  HUB_ROLE_DESIRED_STATES,
  HUB_ROLE_SPAWN_REASONS,
  HUB_RULE_LAYERS,
  HUB_SUB_TASK_DESIRED_ACTIONS,
  type HubInboxMessage,
  type StoredHubAlarm,
  type StoredHubEvent,
  type StoredHubRole,
  type StoredKnownFact,
  type StoredLiaison,
  type StoredReconcileMeta,
  type StoredSubTask,
  type StoredTerminalWatermark,
  type StoredWorkGroup,
} from "./sqlite-hub-types.ts";

const PayloadRecordSchema = z.record(z.string(), z.unknown());
const StoredTriggerEventSchema = z.union([HubTriggerEventSchema, z.enum(HUB_INTERNAL_EVENTS)]);

export const RuleCounterRowSchema = z.object({ trigger_count: z.number().int().nonnegative() });
export const FullRuleCounterRowSchema = z.object({
  scope_key: z.string(),
  rule_id: WakeRuleIdSchema,
  trigger_count: z.number().int().nonnegative(),
});
export const QueueKeyRowSchema = z.object({ queue_key: z.string() });
export const RoleSlotKeyRowSchema = z.object({ role_slot_key: z.string() });
export const EarliestDueRowSchema = z.object({ due_at: IsoTimestampSchema.nullable() });

export const HubEventRowSchema = z.object({
  event_seq: z.number().int().min(1),
  event_id: z.string(),
  source_key: z.string().nullable(),
  queue_key: z.string(),
  layer: z.enum(HUB_RULE_LAYERS),
  trigger_event: StoredTriggerEventSchema,
  project_id: ProjectIdSchema,
  work_group_id: WorkGroupIdSchema.nullable(),
  issue_number: z.number().int().min(1).nullable(),
  subject_key: z.string().nullable(),
  payload_json: z.string(),
  status: z.enum(HUB_EVENT_STATUSES),
  error_code: z.string().nullable(),
  created_at: IsoTimestampSchema,
  processed_at: IsoTimestampSchema.nullable(),
});

export const TerminalWatermarkRowSchema = z.object({
  agent_id: AgentIdSchema,
  terminal_id: TerminalIdSchema.nullable(),
  status: z.union([AgentStatusSchema, z.literal("missing")]),
  busy: z.number().int().min(0).max(1),
  alive: z.number().int().min(0).max(1),
  last_seq: z.number().int(),
  last_turn: z.number().int().nonnegative(),
  status_changed_at_ms: z.number().int().nonnegative().nullable(),
  processed_seq: z.number().int(),
  processed_turn: z.number().int().nonnegative(),
  updated_at: IsoTimestampSchema,
});

export const KnownFactRowSchema = z.object({
  scope_key: z.string(), fact_category: z.string(), commit_sha: z.string(), fact_event: HubTriggerEventSchema,
  subject_key: z.string(), project_id: ProjectIdSchema, work_group_id: WorkGroupIdSchema.nullable(),
  issue_number: z.number().int().min(1).nullable(), payload_json: z.string(), observed_at: IsoTimestampSchema,
});

export const WorkGroupRowSchema = z.object({
  work_group_id: WorkGroupIdSchema, project_id: ProjectIdSchema, issue_number: z.number().int().min(1),
  track: WorkGroupTrackSchema, state: WorkGroupStateSchema, state_epoch: z.number().int().min(1),
  pre_halt_state: WorkGroupStateSchema.nullable(),
  queue_halted: z.number().int().min(0).max(1), halted_reason: z.string().nullable(),
  archived_at: IsoTimestampSchema.nullable(), budget_limit_tokens: z.number().int().positive().nullable().default(null),
  updated_at: IsoTimestampSchema,
});

export const SubTaskRowSchema = z.object({
  work_group_id: WorkGroupIdSchema, issue_number: z.number().int().min(1), project_id: ProjectIdSchema,
  state: SubTaskStateSchema, state_epoch: z.number().int().min(1), pre_halt_state: SubTaskStateSchema.nullable(),
  pr_number: z.number().int().min(1).nullable(), head_sha: z.string().nullable(),
  desired_action: z.enum(HUB_SUB_TASK_DESIRED_ACTIONS).nullable().default(null),
  approved_commit_sha: z.string().nullable().default(null),
  halted_reason: z.string().nullable(), updated_at: IsoTimestampSchema,
});

export const LiaisonRowSchema = z.object({
  project_id: ProjectIdSchema, state: z.enum(HUB_LIAISON_STATES), state_epoch: z.number().int().min(1),
  pre_halt_state: z.enum(HUB_LIAISON_STATES).nullable(),
  queue_halted: z.number().int().min(0).max(1), halted_reason: z.string().nullable(), updated_at: IsoTimestampSchema,
});

export const InboxRowSchema = z.object({
  message_id: z.string(),
  lock_key: z.string(),
  role_slot_key: z.string(),
  project_id: ProjectIdSchema,
  work_group_id: WorkGroupIdSchema.nullable(),
  issue_number: z.number().int().min(1).nullable(),
  target_role: RoleKindSchema,
  rule_id: WakeRuleIdSchema,
  trigger_event: HubTriggerEventSchema,
  prompt_template_key: CapabilityNameSchema,
  payload_json: z.string(),
  status: z.enum(HUB_INBOX_STATUSES),
  entity_state_epoch: z.number().int().min(1),
  wake_id: z.string().nullable(),
  target_agent_id: AgentIdSchema.nullable(),
  created_at: IsoTimestampSchema,
  delivered_at: IsoTimestampSchema.nullable(),
  drop_reason: z.string().nullable(),
  dropped_at: IsoTimestampSchema.nullable(),
});

export const HubRoleRowSchema = z.object({
  role_slot_key: z.string(),
  project_id: ProjectIdSchema,
  work_group_id: WorkGroupIdSchema.nullable(),
  issue_number: z.number().int().min(1).nullable(),
  role: RoleKindSchema,
  agent_id: AgentIdSchema.nullable(),
  terminal_id: TerminalIdSchema.nullable(),
  desired_state: z.enum(HUB_ROLE_DESIRED_STATES),
  confirmed_state: z.enum(HUB_ROLE_CONFIRMED_STATES),
  started_at: IsoTimestampSchema,
  timeout_at: IsoTimestampSchema,
  wake_count: z.number().int().nonnegative(),
  max_wake_count: z.number().int().min(1),
  bypass_turn_count: z.number().int().nonnegative(),
  max_bypass_turn_count: z.number().int().min(1),
  last_observed_turn: z.number().int().nonnegative(),
  expected_hub_turns: z.number().int().nonnegative(),
  active_hub_turn: z.number().int().min(0).max(1),
  tripped_reason: CircuitBreakerReasonSchema.nullable(),
  tripped_at: IsoTimestampSchema.nullable(),
  action_retry_count: z.number().int().nonnegative(),
  next_action_retry_at: IsoTimestampSchema.nullable(),
  instance_generation: z.number().int().nonnegative(),
  spawn_reason: z.enum(HUB_ROLE_SPAWN_REASONS),
  allow_unisolated_fallback: z.number().int().min(0).max(1),
  waiting_since: IsoTimestampSchema.nullable(),
  wait_warned_at: IsoTimestampSchema.nullable(),
  updated_at: IsoTimestampSchema,
});

export const AlarmRowSchema = z.object({
  alarm_key: z.string(), layer: z.enum(HUB_RULE_LAYERS), project_id: ProjectIdSchema,
  work_group_id: WorkGroupIdSchema.nullable(), issue_number: z.number().int().min(1).nullable(),
  role_slot_key: z.string(), armed_at: IsoTimestampSchema, due_at: IsoTimestampSchema,
  duration_ms: z.number().int().min(1), state: z.enum(HUB_ALARM_STATES), generation: z.number().int().min(1),
  baseline_status_changed_ms: z.number().int().nonnegative().nullable(),
  baseline_screen_digest: z.string().nullable(),
  baseline_conversation_write_ms: z.number().int().nonnegative().nullable(),
  probe_retry_count: z.number().int().nonnegative(), next_probe_at: IsoTimestampSchema.nullable(),
  fired_at: IsoTimestampSchema.nullable(), updated_at: IsoTimestampSchema,
});

export const ReconcileMetaRowSchema = z.object({
  desired_round: z.number().int().nonnegative(),
  completed_round: z.number().int().nonnegative(),
  last_snapshot_seq: z.number().int(),
  updated_at: IsoTimestampSchema,
});

export const HubAlertRowSchema = z.object({
  payload_json: z.string(),
  resolved_at: IsoTimestampSchema.nullable(),
});

export function mapHubEventRow(r: z.infer<typeof HubEventRowSchema>): StoredHubEvent {
  return {
    eventSeq: r.event_seq, eventId: r.event_id, sourceKey: r.source_key, queueKey: r.queue_key,
    layer: r.layer, triggerEvent: r.trigger_event, projectId: r.project_id,
    workGroupId: r.work_group_id, issueNumber: r.issue_number, subjectKey: r.subject_key,
    payload: parseJson(r.payload_json, PayloadRecordSchema), status: r.status,
    errorCode: r.error_code, createdAt: r.created_at, processedAt: r.processed_at,
  };
}

export function mapWatermarkRow(r: z.infer<typeof TerminalWatermarkRowSchema>): StoredTerminalWatermark {
  return {
    agentId: r.agent_id, terminalId: r.terminal_id, status: r.status, busy: r.busy === 1,
    alive: r.alive === 1, lastSeq: r.last_seq, lastTurn: r.last_turn,
    statusChangedAtMs: r.status_changed_at_ms, processedSeq: r.processed_seq,
    processedTurn: r.processed_turn, updatedAt: r.updated_at,
  };
}

export function mapKnownFactRow(r: z.infer<typeof KnownFactRowSchema>): StoredKnownFact {
  return {
    scopeKey: r.scope_key, factCategory: r.fact_category, commitSha: r.commit_sha, factEvent: r.fact_event,
    subjectKey: r.subject_key, projectId: r.project_id, workGroupId: r.work_group_id,
    issueNumber: r.issue_number, payload: parseJson(r.payload_json, PayloadRecordSchema), observedAt: r.observed_at,
  };
}

export function mapWorkGroupRow(r: z.infer<typeof WorkGroupRowSchema>): StoredWorkGroup {
  return {
    workGroupId: r.work_group_id, projectId: r.project_id, issueNumber: r.issue_number,
    track: r.track, state: r.state, stateEpoch: r.state_epoch, preHaltState: r.pre_halt_state,
    queueHalted: r.queue_halted === 1, haltedReason: r.halted_reason, archivedAt: r.archived_at,
    budgetLimitTokens: r.budget_limit_tokens, updatedAt: r.updated_at,
  };
}

export function mapSubTaskRow(r: z.infer<typeof SubTaskRowSchema>): StoredSubTask {
  return {
    workGroupId: r.work_group_id, issueNumber: r.issue_number, projectId: r.project_id,
    state: r.state, stateEpoch: r.state_epoch, preHaltState: r.pre_halt_state,
    prNumber: r.pr_number, headSha: r.head_sha, desiredAction: r.desired_action,
    approvedCommitSha: r.approved_commit_sha, haltedReason: r.halted_reason, updatedAt: r.updated_at,
  };
}

export function mapLiaisonRow(r: z.infer<typeof LiaisonRowSchema>): StoredLiaison {
  return {
    projectId: r.project_id, state: r.state, stateEpoch: r.state_epoch, preHaltState: r.pre_halt_state,
    queueHalted: r.queue_halted === 1, haltedReason: r.halted_reason, updatedAt: r.updated_at,
  };
}

export function mapInboxRow(r: z.infer<typeof InboxRowSchema>): HubInboxMessage {
  return {
    messageId: r.message_id, lockKey: r.lock_key, roleSlotKey: r.role_slot_key,
    projectId: r.project_id, workGroupId: r.work_group_id, issueNumber: r.issue_number,
    targetRole: r.target_role, ruleId: r.rule_id, triggerEvent: r.trigger_event,
    promptTemplateKey: r.prompt_template_key, payload: parseJson(r.payload_json, PayloadRecordSchema),
    status: r.status, entityStateEpoch: r.entity_state_epoch, wakeId: r.wake_id, targetAgentId: r.target_agent_id,
    createdAt: r.created_at, deliveredAt: r.delivered_at,
    dropReason: r.drop_reason, droppedAt: r.dropped_at,
  };
}

export function mapHubRoleRow(r: z.infer<typeof HubRoleRowSchema>): StoredHubRole {
  return {
    roleSlotKey: r.role_slot_key, projectId: r.project_id, workGroupId: r.work_group_id,
    issueNumber: r.issue_number, role: r.role, agentId: r.agent_id, terminalId: r.terminal_id,
    desiredState: r.desired_state, confirmedState: r.confirmed_state, startedAt: r.started_at,
    timeoutAt: r.timeout_at, wakeCount: r.wake_count, maxWakeCount: r.max_wake_count,
    bypassTurnCount: r.bypass_turn_count, maxBypassTurnCount: r.max_bypass_turn_count,
    lastObservedTurn: r.last_observed_turn, expectedHubTurns: r.expected_hub_turns,
    activeHubTurn: r.active_hub_turn === 1, trippedReason: r.tripped_reason, trippedAt: r.tripped_at,
    actionRetryCount: r.action_retry_count, nextActionRetryAt: r.next_action_retry_at,
    instanceGeneration: r.instance_generation, spawnReason: r.spawn_reason,
    allowUnisolatedFallback: r.allow_unisolated_fallback === 1,
    waitingSince: r.waiting_since, waitWarnedAt: r.wait_warned_at, updatedAt: r.updated_at,
  };
}

export function mapAlarmRow(r: z.infer<typeof AlarmRowSchema>): StoredHubAlarm {
  return {
    alarmKey: r.alarm_key, layer: r.layer, projectId: r.project_id, workGroupId: r.work_group_id,
    issueNumber: r.issue_number, roleSlotKey: r.role_slot_key, armedAt: r.armed_at,
    dueAt: r.due_at, durationMs: r.duration_ms, state: r.state, generation: r.generation,
    baselineStatusChangedMs: r.baseline_status_changed_ms,
    baselineScreenDigest: r.baseline_screen_digest,
    baselineConversationWriteMs: r.baseline_conversation_write_ms,
    probeRetryCount: r.probe_retry_count, nextProbeAt: r.next_probe_at,
    firedAt: r.fired_at, updatedAt: r.updated_at,
  };
}

export function mapReconcileMetaRow(r: z.infer<typeof ReconcileMetaRowSchema>): StoredReconcileMeta {
  return {
    desiredRound: r.desired_round, completedRound: r.completed_round,
    lastSnapshotSeq: r.last_snapshot_seq, updatedAt: r.updated_at,
  };
}

export function mapHubAlertRow(r: z.infer<typeof HubAlertRowSchema>): HubAlert {
  const parsed = parseJson(r.payload_json, HubAlertSchema);
  return r.resolved_at === parsed.resolvedAt ? parsed : { ...parsed, resolvedAt: r.resolved_at };
}
