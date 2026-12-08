import { randomBytes } from "node:crypto";
import type {
  AgentId,
  AgentProvider,
  ListTaskAccountingInput,
  ListTaskAccountingOutput,
  ProjectId,
  RecordPostMergeIssueInput,
  RecordPostMergeIssueOutput,
  RoleKind,
  TaskAccountingOutcome,
  TaskAccountingRecord,
  TaskAccountingSummary,
  WorkGroupId,
  WorkGroupTrack,
} from "@orca-board/contract";
import type { TaskAccountingStoragePort } from "../../../adapters/sqlite-task-accounting.ts";
import { mergeRoleTokenBreakdown, scanIncrementalConversationTokens } from "./token-ledger.ts";

export interface TaskAccountingServiceOptions {
  readonly store: TaskAccountingStoragePort;
  readonly getCacheReadWeightBps?: () => number;
  readonly now?: () => Date;
}

interface SyncRoleConversationUsageInput {
  readonly workGroupId: WorkGroupId;
  readonly agentId: AgentId;
  readonly role: RoleKind;
  readonly provider: AgentProvider;
  readonly conversationText: string;
}

interface SyncRoleConversationUsageResult {
  readonly record: TaskAccountingRecord;
  readonly deltaEffectiveTokens: number;
  readonly budgetExceeded: boolean;
}

export interface TaskAccountingService {
  initializeTask(params: {
    readonly workGroupId: WorkGroupId;
    readonly projectId: ProjectId;
    readonly issueNumber: number;
    readonly track: WorkGroupTrack;
    readonly budgetLimitTokens: number;
  }): TaskAccountingRecord;
  syncRoleConversationUsage(
    input: SyncRoleConversationUsageInput,
  ): SyncRoleConversationUsageResult | null;
  recordOwnerIntervention(params: {
    readonly workGroupId: WorkGroupId;
    readonly interventionKey: string;
    readonly kind: string;
    readonly detail: string;
  }): boolean;
  incrementReworkRound(workGroupId: WorkGroupId): number;
  completeTask(workGroupId: WorkGroupId, outcome: TaskAccountingOutcome): TaskAccountingRecord | null;
  getTaskAccounting(workGroupId: WorkGroupId): TaskAccountingRecord | null;
  listTaskAccounting(filter?: ListTaskAccountingInput): ListTaskAccountingOutput;
  recordPostMergeIssue(input: RecordPostMergeIssueInput): RecordPostMergeIssueOutput | null;
}

function summarizeTasks(tasks: readonly TaskAccountingRecord[]): TaskAccountingSummary {
  let completedTasks = 0;
  let escalatedTasks = 0;
  let haltedTasks = 0;
  let totalEffectiveTokens = 0;
  let totalOwnerInterventions = 0;
  let totalReworkRounds = 0;
  let totalPostMergeIssues = 0;
  let durationSum = 0;
  let durationCount = 0;

  for (const t of tasks) {
    if (t.outcome === "completed" || t.outcome === "disbanded") completedTasks += 1;
    if (t.outcome === "escalated") escalatedTasks += 1;
    if (t.outcome === "halted") haltedTasks += 1;
    totalEffectiveTokens += t.tokenLedger.effectiveTokens;
    totalOwnerInterventions += t.ownerInterventionCount;
    totalReworkRounds += t.reworkRounds;
    totalPostMergeIssues += t.postMergeIssueCount;
    if (t.durationMs > 0) {
      durationSum += t.durationMs;
      durationCount += 1;
    }
  }
  return {
    totalTasks: tasks.length,
    completedTasks,
    escalatedTasks,
    haltedTasks,
    totalEffectiveTokens,
    totalOwnerInterventions,
    totalReworkRounds,
    totalPostMergeIssues,
    averageDurationMs: durationCount > 0 ? Math.round(durationSum / durationCount) : 0,
  };
}

class TaskAccountingServiceImpl implements TaskAccountingService {
  private readonly store: TaskAccountingStoragePort;
  private readonly cacheWeightBps: () => number;
  private readonly now: () => Date;

  constructor(options: TaskAccountingServiceOptions) {
    this.store = options.store;
    this.cacheWeightBps = options.getCacheReadWeightBps ?? (() => 500);
    this.now = options.now ?? (() => new Date());
  }

  initializeTask(params: {
    readonly workGroupId: WorkGroupId;
    readonly projectId: ProjectId;
    readonly issueNumber: number;
    readonly track: WorkGroupTrack;
    readonly budgetLimitTokens: number;
  }): TaskAccountingRecord {
    return this.store.initTask({ ...params, startedAt: this.now().toISOString() });
  }

  syncRoleConversationUsage(
    input: SyncRoleConversationUsageInput,
  ): SyncRoleConversationUsageResult | null {
    const existing = this.store.getTask(input.workGroupId);
    if (existing === null) return null;
    const nowIso = this.now().toISOString();
    const cursor = this.store.getTokenCursor(input.workGroupId, input.agentId);
    const scanned = scanIncrementalConversationTokens({
      provider: input.provider,
      rawText: input.conversationText,
      cursor,
      cacheReadWeightBps: this.cacheWeightBps(),
    });
    this.store.upsertTokenCursor({
      workGroupId: input.workGroupId,
      agentId: input.agentId,
      role: input.role,
      byteOffset: scanned.nextByteOffset,
      seenMessageIds: scanned.nextSeenMessageIds,
      lastRawLength: scanned.nextRawLength,
      updatedAt: nowIso,
    });
    const d = scanned.delta;
    if (d.effectiveTokens === 0 && d.inputTokens === 0 && d.outputTokens === 0 && d.estimatedTokens === 0) {
      return { record: existing, deltaEffectiveTokens: 0, budgetExceeded: existing.tokenLedger.budgetExceeded };
    }
    const updated = this.store.updateTokenTotals({
      workGroupId: input.workGroupId,
      inputTokens: existing.tokenLedger.inputTokens + d.inputTokens,
      cacheCreationInputTokens: existing.tokenLedger.cacheCreationInputTokens + d.cacheCreationInputTokens,
      cacheReadInputTokens: existing.tokenLedger.cacheReadInputTokens + d.cacheReadInputTokens,
      outputTokens: existing.tokenLedger.outputTokens + d.outputTokens,
      effectiveTokens: existing.tokenLedger.effectiveTokens + d.effectiveTokens,
      estimatedTokens: existing.tokenLedger.estimatedTokens + d.estimatedTokens,
      byRole: mergeRoleTokenBreakdown(existing.tokenLedger.byRole, input.role, d),
      updatedAt: nowIso,
    });
    if (updated === null) return null;
    return {
      record: updated,
      deltaEffectiveTokens: d.effectiveTokens,
      budgetExceeded: updated.tokenLedger.budgetExceeded,
    };
  }

  recordOwnerIntervention(params: {
    readonly workGroupId: WorkGroupId;
    readonly interventionKey: string;
    readonly kind: string;
    readonly detail: string;
  }): boolean {
    return this.store.recordOwnerIntervention({
      interventionId: params.interventionKey,
      workGroupId: params.workGroupId,
      kind: params.kind,
      detail: params.detail,
      recordedAt: this.now().toISOString(),
    });
  }

  incrementReworkRound(workGroupId: WorkGroupId): number {
    return this.store.incrementReworkRounds(workGroupId, this.now().toISOString());
  }

  completeTask(workGroupId: WorkGroupId, outcome: TaskAccountingOutcome): TaskAccountingRecord | null {
    const existing = this.store.getTask(workGroupId);
    if (existing === null) return null;
    const nowDate = this.now();
    const nowIso = nowDate.toISOString();
    const durationMs = Math.max(0, nowDate.getTime() - Date.parse(existing.startedAt));
    return this.store.setTaskOutcome({
      workGroupId,
      outcome,
      completedAt: outcome === "in_progress" ? null : nowIso,
      durationMs,
      updatedAt: nowIso,
    });
  }

  getTaskAccounting(workGroupId: WorkGroupId): TaskAccountingRecord | null {
    const rec = this.store.getTask(workGroupId);
    if (rec === null) return null;
    if (rec.outcome === "in_progress") {
      return { ...rec, durationMs: Math.max(0, this.now().getTime() - Date.parse(rec.startedAt)) };
    }
    return rec;
  }

  listTaskAccounting(filter?: ListTaskAccountingInput): ListTaskAccountingOutput {
    const nowDate = this.now();
    const raw = this.store.listTasks({
      ...(filter?.projectId !== undefined ? { projectId: filter.projectId } : {}),
      ...(filter?.track !== undefined ? { track: filter.track } : {}),
      ...(filter?.outcome !== undefined ? { outcome: filter.outcome } : {}),
      ...(filter?.limit !== undefined ? { limit: filter.limit } : {}),
    });
    const tasks = raw.map((rec) =>
      rec.outcome === "in_progress"
        ? { ...rec, durationMs: Math.max(0, nowDate.getTime() - Date.parse(rec.startedAt)) }
        : rec,
    );
    return { serverTime: nowDate.toISOString(), summary: summarizeTasks(tasks), tasks };
  }

  recordPostMergeIssue(input: RecordPostMergeIssueInput): RecordPostMergeIssueOutput | null {
    const recordId = `pmi:${randomBytes(8).toString("hex")}`;
    const res = this.store.appendPostMergeIssue({
      recordId,
      workGroupId: input.workGroupId,
      linkedIssueNumber: input.linkedIssueNumber ?? null,
      summary: input.summary,
      recordedAt: this.now().toISOString(),
    });
    if (res === null) return null;
    return { workGroupId: input.workGroupId, postMergeIssueCount: res.postMergeIssueCount, record: res.record };
  }
}

export function createTaskAccountingService(
  options: TaskAccountingServiceOptions,
): TaskAccountingService {
  return new TaskAccountingServiceImpl(options);
}
