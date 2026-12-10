import type {
  AgentId,
  ListQuestionsOutput,
  PendingQuestion,
  ProjectQuestionGroup,
  QuestionId,
} from "@orca-board/contract";
import type { BoardApiErrorCode } from "../shared/api-client.ts";
import { ObservableState } from "../shared/observable-store.ts";

export type QuestionFeedbackNotice =
  | { readonly kind: "answered"; readonly questionId: QuestionId; readonly agentId: AgentId | null }
  | { readonly kind: "already_answered"; readonly questionId: QuestionId; readonly agentId: AgentId | null }
  | { readonly kind: "withdrawn"; readonly questionId: QuestionId; readonly agentId: AgentId | null }
  | {
      readonly kind: "error";
      readonly questionId: QuestionId;
      readonly agentId: AgentId | null;
      readonly errorCode: BoardApiErrorCode;
    };

export interface QuestionStoreSnapshot {
  readonly groups: readonly ProjectQuestionGroup[];
  readonly questions: readonly PendingQuestion[];
  readonly totalCount: number;
  readonly hasLoaded: boolean;
  readonly isLoading: boolean;
  readonly errorCode: BoardApiErrorCode | null;
  readonly serverTime: string | null;
  readonly submittingIds: ReadonlySet<QuestionId>;
  readonly feedback: QuestionFeedbackNotice | null;
  readonly feedbackByAgent: Readonly<Record<string, QuestionFeedbackNotice>>;
}

export interface QuestionStore {
  getSnapshot(): QuestionStoreSnapshot;
  subscribe(listener: () => void): () => void;
  setLoading(loading: boolean): void;
  replaceFromList(output: ListQuestionsOutput): void;
  setError(code: BoardApiErrorCode | null): void;
  beginSubmitting(questionId: QuestionId): boolean;
  finishSubmitting(questionId: QuestionId): void;
  removeQuestion(questionId: QuestionId): void;
  setFeedback(feedback: QuestionFeedbackNotice | null): void;
  dismissAgentFeedback(agentId: AgentId): void;
  clearAll(): void;
}

const EMPTY_SUBMITTING_IDS: ReadonlySet<QuestionId> = new Set();
const EMPTY_FEEDBACK_BY_AGENT: Readonly<Record<string, QuestionFeedbackNotice>> = {};

const EMPTY_SNAPSHOT: QuestionStoreSnapshot = {
  groups: [],
  questions: [],
  totalCount: 0,
  hasLoaded: false,
  isLoading: false,
  errorCode: null,
  serverTime: null,
  submittingIds: EMPTY_SUBMITTING_IDS,
  feedback: null,
  feedbackByAgent: EMPTY_FEEDBACK_BY_AGENT,
};

function omitFeedbackForAgent(
  byAgent: Readonly<Record<string, QuestionFeedbackNotice>>,
  agentId: AgentId,
): Readonly<Record<string, QuestionFeedbackNotice>> {
  if (byAgent[agentId] === undefined) return byAgent;
  const next: Record<string, QuestionFeedbackNotice> = {};
  for (const [key, value] of Object.entries(byAgent)) {
    if (key !== agentId) next[key] = value;
  }
  return next;
}

function pruneQuestionFromGroups(
  groups: readonly ProjectQuestionGroup[],
  questionId: QuestionId,
): readonly ProjectQuestionGroup[] {
  const nextGroups: ProjectQuestionGroup[] = [];
  for (const group of groups) {
    const remaining = group.questions.filter((q) => q.id !== questionId);
    const first = remaining[0];
    if (first === undefined) continue;
    nextGroups.push({
      ...group,
      oldestAskedAt: first.askedAt,
      questions: remaining,
    });
  }
  return nextGroups;
}

class QuestionStoreImpl
  extends ObservableState<QuestionStoreSnapshot>
  implements QuestionStore
{
  private readonly inFlightIds = new Set<QuestionId>();

  constructor() {
    super(EMPTY_SNAPSHOT);
  }

  setLoading(loading: boolean): void {
    if (this.snapshot.isLoading === loading) return;
    this.setSnapshot({ ...this.snapshot, isLoading: loading });
  }

  replaceFromList(output: ListQuestionsOutput): void {
    this.setSnapshot({
      ...this.snapshot,
      groups: output.groups,
      questions: output.questions,
      totalCount: output.totalCount,
      hasLoaded: true,
      isLoading: false,
      errorCode: null,
      serverTime: output.serverTime,
    });
  }

  setError(code: BoardApiErrorCode | null): void {
    if (this.snapshot.errorCode === code && !this.snapshot.isLoading) return;
    this.setSnapshot({
      ...this.snapshot,
      isLoading: false,
      errorCode: code,
    });
  }

  beginSubmitting(questionId: QuestionId): boolean {
    if (this.inFlightIds.has(questionId)) {
      return false;
    }
    this.inFlightIds.add(questionId);
    this.setSnapshot({
      ...this.snapshot,
      submittingIds: new Set(this.inFlightIds),
    });
    return true;
  }

  finishSubmitting(questionId: QuestionId): void {
    if (!this.inFlightIds.delete(questionId)) return;
    this.setSnapshot({
      ...this.snapshot,
      submittingIds: new Set(this.inFlightIds),
    });
  }

  removeQuestion(questionId: QuestionId): void {
    const nextQuestions = this.snapshot.questions.filter(
      (q) => q.id !== questionId,
    );
    if (nextQuestions.length === this.snapshot.questions.length) return;
    const nextGroups = pruneQuestionFromGroups(this.snapshot.groups, questionId);
    this.setSnapshot({
      ...this.snapshot,
      groups: nextGroups,
      questions: nextQuestions,
      totalCount: nextQuestions.length,
    });
  }

  setFeedback(feedback: QuestionFeedbackNotice | null): void {
    if (feedback === null) {
      const previousAgentId = this.snapshot.feedback?.agentId ?? null;
      const nextByAgent =
        previousAgentId !== null
          ? omitFeedbackForAgent(this.snapshot.feedbackByAgent, previousAgentId)
          : this.snapshot.feedbackByAgent;
      this.setSnapshot({ ...this.snapshot, feedback: null, feedbackByAgent: nextByAgent });
      return;
    }
    const nextByAgent =
      feedback.agentId !== null
        ? { ...this.snapshot.feedbackByAgent, [feedback.agentId]: feedback }
        : this.snapshot.feedbackByAgent;
    this.setSnapshot({ ...this.snapshot, feedback, feedbackByAgent: nextByAgent });
  }

  dismissAgentFeedback(agentId: AgentId): void {
    const nextByAgent = omitFeedbackForAgent(this.snapshot.feedbackByAgent, agentId);
    const nextGlobal = this.snapshot.feedback?.agentId === agentId ? null : this.snapshot.feedback;
    if (nextByAgent === this.snapshot.feedbackByAgent && nextGlobal === this.snapshot.feedback) {
      return;
    }
    this.setSnapshot({ ...this.snapshot, feedback: nextGlobal, feedbackByAgent: nextByAgent });
  }

  clearAll(): void {
    this.inFlightIds.clear();
    this.setSnapshot(EMPTY_SNAPSHOT);
  }
}

export function createQuestionStore(): QuestionStore {
  return new QuestionStoreImpl();
}
