import { randomBytes } from "node:crypto";
import {
  QuestionIdSchema,
  type AgentId,
  type AnswerQuestionInput,
  type CancelQuestionInput,
  type ClaudePermissionHookOutput,
  type Identity,
  type ListQuestionsOutput,
  type PendingQuestion,
  type QuestionCancelReason,
  type QuestionId,
  type RegisterQuestionInput,
  type ResolvedQuestionAnswer,
  type WaitQuestionInput,
  type WaitQuestionOutput,
} from "@orca-board/contract";
import type { AuthenticatedCredential } from "./auth-service.ts";
import {
  resolveQuestionCallerMetadata,
  type AnswerQuestionResult,
  type CancelQuestionResult,
  type QuestionService,
  type QuestionServiceError,
  type QuestionServiceOptions,
  type RegisterQuestionResult,
  type WaitQuestionResult,
} from "./question-caller-meta.ts";
import {
  compareQuestionsOldestFirst,
  groupQuestionsByProject,
  validateAndBuildQuestionAnswer,
} from "./question-helpers.ts";
import {
  collectObservedQuestions,
  type ObservedReadOnlyReason,
} from "./question-observed-builder.ts";

export type {
  QuestionService,
  QuestionServiceError,
  QuestionServiceOptions,
};

interface InternalQuestionRecord {
  readonly question: PendingQuestion;
  readonly ownerIdentity: Identity;
  readonly clientRequestId: string | null;
  readonly rawClaudeQuestions: readonly Readonly<Record<string, unknown>>[] | undefined;
  readonly registeredAtMs: number;
  sawWaiting: boolean;
  status: "pending" | "answered" | "cancelled";
  answer: ResolvedQuestionAnswer | null;
  claudeHookOutput: ClaudePermissionHookOutput | undefined;
  cancelReason: QuestionCancelReason | null;
  resolvedAtMs: number | null;
  activeWaiters: number;
  lastTouchMs: number;
  readonly listeners: Set<() => void>;
}

const DEFAULT_HOOK_IDLE_GRACE_MS = 65_000;
const DEFAULT_RESOLVED_RETENTION_MS = 60_000;
const DEFAULT_SWEEP_INTERVAL_MS = 10_000;
const CLOCK_SKEW_TOLERANCE_MS = 2_000;

function canCallerAccessRecord(identity: Identity, record: InternalQuestionRecord): boolean {
  if (identity.kind === "standalone_agent") return record.question.agentId === identity.agentId;
  if (identity.kind === "role") {
    return record.ownerIdentity.kind === "role" && record.ownerIdentity.projectId === identity.projectId && record.ownerIdentity.role === identity.role;
  }
  return false;
}

class QuestionServiceImpl implements QuestionService {
  private readonly options: QuestionServiceOptions;
  private readonly now: () => Date;
  private readonly hookIdleGraceMs: number;
  private readonly resolvedRetentionMs: number;
  private readonly records = new Map<QuestionId, InternalQuestionRecord>();
  private readonly observedReadOnlyIds = new Map<QuestionId, ObservedReadOnlyReason>();
  private readonly unsubscribeLifecycle: () => void;
  private sweepTimer: NodeJS.Timeout | null = null;
  private nextQuestionNumber = 1;

  constructor(options: QuestionServiceOptions) {
    this.options = options;
    this.now = options.now ?? (() => new Date());
    this.hookIdleGraceMs = options.hookIdleGraceMs ?? DEFAULT_HOOK_IDLE_GRACE_MS;
    this.resolvedRetentionMs = options.resolvedRetentionMs ?? DEFAULT_RESOLVED_RETENTION_MS;
    this.unsubscribeLifecycle = options.boardService.onAgentLifecycleChange((ev) => {
      if (ev.kind === "removed") this.cancelHookQuestionsForAgent(ev.agentId, "agent_removed");
      else this.handleAgentStatusUpdate(ev.agentId, ev.status, ev.statusSince);
    });
    this.sweepTimer = setInterval(() => { this.sweepStaleQuestionsOnce(); }, options.sweepIntervalMs ?? DEFAULT_SWEEP_INTERVAL_MS);
    this.sweepTimer.unref();
  }

  private countPendingInMemory(): number {
    let count = 0;
    for (const rec of this.records.values()) if (rec.status === "pending") count += 1;
    return count;
  }

  private wakeListeners(record: InternalQuestionRecord): void {
    for (const fn of [...record.listeners]) fn();
    record.listeners.clear();
  }

  private cancelRecord(record: InternalQuestionRecord, reason: QuestionCancelReason): void {
    if (record.status !== "pending") return;
    record.status = "cancelled";
    record.cancelReason = reason;
    record.resolvedAtMs = this.now().getTime();
    this.wakeListeners(record);
    this.options.boardService.notifyQuestionsChanged?.("cancelled", record.question.id, this.countPendingInMemory());
    this.options.logger.operation("question_cancelled", { questionId: record.question.id, reason });
  }

  private cancelHookQuestionsForAgent(agentId: AgentId, reason: QuestionCancelReason): void {
    for (const rec of this.records.values()) {
      if (rec.status === "pending" && rec.question.source === "hook" && rec.question.agentId === agentId) {
        this.cancelRecord(rec, reason);
      }
    }
  }

  private handleAgentStatusUpdate(agentId: AgentId, status: string, statusSince: string | undefined): void {
    const statusSinceMs = statusSince !== undefined ? Date.parse(statusSince) : Number.NaN;
    for (const rec of this.records.values()) {
      if (rec.status !== "pending" || rec.question.source !== "hook" || rec.question.agentId !== agentId) continue;
      if (status === "waiting") { rec.sawWaiting = true; continue; }
      const leftAfterRegister = Number.isFinite(statusSinceMs) && statusSinceMs > rec.registeredAtMs + CLOCK_SKEW_TOLERANCE_MS;
      if (rec.sawWaiting || leftAfterRegister) this.cancelRecord(rec, "agent_left_waiting");
    }
  }

  registerQuestion(identity: Identity, input: RegisterQuestionInput): RegisterQuestionResult {
    const meta = resolveQuestionCallerMetadata(identity, input, this.options.boardService, this.options.store);
    if (!meta.ok) return meta;
    if (input.clientRequestId !== undefined) {
      for (const existing of this.records.values()) {
        if (existing.status === "pending" && existing.clientRequestId === input.clientRequestId && canCallerAccessRecord(identity, existing)) {
          existing.lastTouchMs = this.now().getTime();
          return { ok: true, output: { question: existing.question, deduplicated: true } };
        }
      }
    }
    const nowDate = this.now();
    const id = QuestionIdSchema.parse(`q:${randomBytes(12).toString("hex")}`);
    const question: PendingQuestion = {
      id, questionNumber: this.nextQuestionNumber, source: input.source, answerableOnBoard: true,
      kind: input.kind, agentId: meta.agentId, agentName: meta.agentName, provider: meta.provider,
      machineCode: meta.machineCode, machineLabel: meta.machineLabel, projectId: meta.projectId,
      projectName: meta.projectName, isWorkerRole: meta.isWorkerRole, askedAt: nowDate.toISOString(),
      ...(input.approval !== undefined ? { approval: input.approval } : {}),
      ...(input.askUser !== undefined ? { askUser: input.askUser } : {}),
    };
    this.nextQuestionNumber += 1;
    this.records.set(id, {
      question, ownerIdentity: identity, clientRequestId: input.clientRequestId ?? null,
      rawClaudeQuestions: input.rawClaudeQuestions, registeredAtMs: nowDate.getTime(),
      sawWaiting: meta.sawWaiting, status: "pending", answer: null, claudeHookOutput: undefined,
      cancelReason: null, resolvedAtMs: null, activeWaiters: 0, lastTouchMs: nowDate.getTime(), listeners: new Set(),
    });
    this.options.boardService.notifyQuestionsChanged?.("registered", id, this.countPendingInMemory());
    this.options.logger.operation("question_registered", { questionId: id, source: input.source, kind: input.kind, agentId: meta.agentId });
    return { ok: true, output: { question, deduplicated: false } };
  }

  private buildWaitOutput(record: InternalQuestionRecord): WaitQuestionOutput {
    const serverTime = this.now().toISOString();
    if (record.status === "answered" && record.answer !== null) {
      return {
        status: "answered", questionId: record.question.id, serverTime, answer: record.answer,
        ...(record.claudeHookOutput !== undefined ? { claudeHookOutput: record.claudeHookOutput } : {}),
      };
    }
    if (record.status === "cancelled") {
      return { status: "cancelled", questionId: record.question.id, serverTime, reason: record.cancelReason ?? "caller_cancelled" };
    }
    return { status: "pending", questionId: record.question.id, serverTime };
  }

  async waitQuestion(identity: Identity, input: WaitQuestionInput, signal?: AbortSignal): Promise<WaitQuestionResult> {
    const record = this.records.get(input.questionId);
    if (record === undefined) return { ok: false, code: "QUESTION_NOT_FOUND", questionId: input.questionId };
    if (!canCallerAccessRecord(identity, record)) return { ok: false, code: "FORBIDDEN", identity: identity.kind, procedure: "questions.wait" };
    record.lastTouchMs = this.now().getTime();
    if (record.status !== "pending") return { ok: true, output: this.buildWaitOutput(record) };
    record.activeWaiters += 1;
    try {
      await new Promise<void>((resolveWait) => {
        if (record.status !== "pending" || signal?.aborted === true) { resolveWait(); return; }
        const onDone = (): void => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onDone);
          record.listeners.delete(onDone);
          resolveWait();
        };
        const timer = setTimeout(onDone, input.timeoutSeconds * 1000);
        timer.unref();
        record.listeners.add(onDone);
        signal?.addEventListener("abort", onDone, { once: true });
      });
    } finally {
      record.activeWaiters = Math.max(0, record.activeWaiters - 1);
      record.lastTouchMs = this.now().getTime();
    }
    return { ok: true, output: this.buildWaitOutput(record) };
  }

  cancelQuestion(identity: Identity, input: CancelQuestionInput): CancelQuestionResult {
    const record = this.records.get(input.questionId);
    if (record === undefined) return { ok: false, code: "QUESTION_NOT_FOUND", questionId: input.questionId };
    if (!canCallerAccessRecord(identity, record)) return { ok: false, code: "FORBIDDEN", identity: identity.kind, procedure: "questions.cancel" };
    if (record.status === "answered") return { ok: true, output: { questionId: input.questionId, cancelled: false, status: "answered" } };
    const wasPending = record.status === "pending";
    if (wasPending) this.cancelRecord(record, input.reason);
    return { ok: true, output: { questionId: input.questionId, cancelled: wasPending, status: "cancelled" } };
  }

  async listQuestions(): Promise<ListQuestionsOutput> {
    this.sweepStaleQuestionsOnce();
    const pending: PendingQuestion[] = [];
    const agentsWithActiveHook = new Set<AgentId>();
    for (const rec of this.records.values()) {
      if (rec.status !== "pending") continue;
      pending.push(rec.question);
      if (rec.question.source === "hook" && rec.question.agentId !== null) agentsWithActiveHook.add(rec.question.agentId);
    }
    const nowIso = this.now().toISOString();
    const observed = await collectObservedQuestions({
      boardService: this.options.boardService,
      ...(this.options.conversationService !== undefined ? { conversationService: this.options.conversationService } : {}),
      ...(this.options.homeDir !== undefined ? { homeDir: this.options.homeDir } : {}),
      agentsWithActiveHook, startingQuestionNumber: this.nextQuestionNumber + 10_000, nowIso,
    });
    this.observedReadOnlyIds.clear();
    for (const [id, reason] of observed.readOnlyIds.entries()) this.observedReadOnlyIds.set(id, reason);
    pending.push(...observed.items);
    const sorted = [...pending].sort(compareQuestionsOldestFirst);
    return { serverTime: nowIso, totalCount: sorted.length, questions: sorted, groups: [...groupQuestionsByProject(sorted)] };
  }

  answerQuestion(auth: AuthenticatedCredential, input: AnswerQuestionInput): AnswerQuestionResult {
    if (auth.identity.kind !== "owner") return { ok: false, code: "FORBIDDEN", identity: auth.identity.kind, procedure: "questions.answer" };
    if (auth.origin !== "board_device") return { ok: false, code: "BOARD_DEVICE_CREDENTIAL_REQUIRED", procedure: "questions.answer" };
    const readOnlyReason = this.observedReadOnlyIds.get(input.questionId);
    if (readOnlyReason !== undefined || input.questionId.startsWith("q:obs_") || input.questionId.startsWith("q:login_")) {
      return { ok: false, code: "QUESTION_NOT_ANSWERABLE_ON_BOARD", questionId: input.questionId, reason: readOnlyReason ?? (input.questionId.startsWith("q:login_") ? "login_on_machine" : "observed_terminal_only") };
    }
    const record = this.records.get(input.questionId);
    if (record === undefined) return { ok: false, code: "QUESTION_NOT_FOUND", questionId: input.questionId };
    if (record.status !== "pending") return { ok: false, code: "QUESTION_ALREADY_RESOLVED", questionId: input.questionId, status: record.status };
    const nowDate = this.now();
    const answeredAt = nowDate.toISOString();
    const built = validateAndBuildQuestionAnswer({
      question: record.question, payload: input.answer,
      ...(record.rawClaudeQuestions !== undefined ? { rawClaudeQuestions: record.rawClaudeQuestions } : {}),
      answeredAt,
    });
    if (!built.ok) return { ok: false, code: "INVALID_QUESTION_ANSWER", questionId: input.questionId, reason: built.reason };
    record.status = "answered";
    record.answer = built.resolved;
    record.claudeHookOutput = built.claudeHookOutput;
    record.resolvedAtMs = nowDate.getTime();
    this.wakeListeners(record);
    this.options.boardService.notifyQuestionsChanged?.("answered", input.questionId, this.countPendingInMemory());
    this.options.logger.operation("question_answered", { questionId: input.questionId, kind: record.question.kind });
    return { ok: true, output: { questionId: input.questionId, serverTime: answeredAt, answer: built.resolved } };
  }

  sweepStaleQuestionsOnce(): void {
    const nowMs = this.now().getTime();
    for (const [id, rec] of [...this.records.entries()]) {
      if (rec.status === "pending") {
        if (rec.question.source === "hook" && rec.activeWaiters === 0 && nowMs - rec.lastTouchMs >= this.hookIdleGraceMs) {
          this.cancelRecord(rec, "hook_disconnected");
        }
        continue;
      }
      if (rec.resolvedAtMs !== null && nowMs - rec.resolvedAtMs >= this.resolvedRetentionMs) this.records.delete(id);
    }
  }

  close(): void {
    if (this.sweepTimer !== null) { clearInterval(this.sweepTimer); this.sweepTimer = null; }
    this.unsubscribeLifecycle();
    for (const rec of this.records.values()) this.wakeListeners(rec);
    this.records.clear();
  }
}

export function createQuestionService(options: QuestionServiceOptions): QuestionService {
  return new QuestionServiceImpl(options);
}
