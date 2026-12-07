import type {
  AgentId,
  AnswerQuestionInput,
  AnswerQuestionOutput,
  CancelQuestionInput,
  CancelQuestionOutput,
  Identity,
  ListQuestionsOutput,
  PendingQuestion,
  QuestionId,
  RegisterQuestionInput,
  RegisterQuestionOutput,
  WaitQuestionInput,
  WaitQuestionOutput,
} from "@orca-board/contract";
import type { ServerLogger } from "../adapters/logger.ts";
import type { StoragePort } from "../adapters/sqlite-store.ts";
import type { AuthenticatedCredential } from "./auth-service.ts";
import type { BoardService } from "./board-service.ts";
import type { ConversationService } from "./conversation-service.ts";
import type { ObservedReadOnlyReason } from "./question-observed-builder.ts";

export interface QuestionServiceOptions {
  readonly boardService: BoardService;
  readonly conversationService?: ConversationService;
  readonly store: StoragePort;
  readonly logger: ServerLogger;
  readonly homeDir?: string;
  readonly hookIdleGraceMs?: number;
  readonly resolvedRetentionMs?: number;
  readonly sweepIntervalMs?: number;
  readonly now?: () => Date;
}

export type QuestionServiceError =
  | { readonly ok: false; readonly code: "FORBIDDEN"; readonly identity: Identity["kind"]; readonly procedure: string }
  | { readonly ok: false; readonly code: "AGENT_NOT_FOUND"; readonly agentId: AgentId }
  | { readonly ok: false; readonly code: "QUESTION_NOT_FOUND"; readonly questionId: QuestionId }
  | { readonly ok: false; readonly code: "QUESTION_ALREADY_RESOLVED"; readonly questionId: QuestionId; readonly status: "answered" | "cancelled" }
  | { readonly ok: false; readonly code: "QUESTION_NOT_ANSWERABLE_ON_BOARD"; readonly questionId: QuestionId; readonly reason: ObservedReadOnlyReason }
  | { readonly ok: false; readonly code: "BOARD_DEVICE_CREDENTIAL_REQUIRED"; readonly procedure: string }
  | { readonly ok: false; readonly code: "INVALID_QUESTION_ANSWER"; readonly questionId: QuestionId; readonly reason: string };

export type RegisterQuestionResult = { readonly ok: true; readonly output: RegisterQuestionOutput } | QuestionServiceError;
export type WaitQuestionResult = { readonly ok: true; readonly output: WaitQuestionOutput } | QuestionServiceError;
export type CancelQuestionResult = { readonly ok: true; readonly output: CancelQuestionOutput } | QuestionServiceError;
export type AnswerQuestionResult = { readonly ok: true; readonly output: AnswerQuestionOutput } | QuestionServiceError;

export interface QuestionService {
  registerQuestion(identity: Identity, input: RegisterQuestionInput): RegisterQuestionResult;
  waitQuestion(identity: Identity, input: WaitQuestionInput, signal?: AbortSignal): Promise<WaitQuestionResult>;
  cancelQuestion(identity: Identity, input: CancelQuestionInput): CancelQuestionResult;
  listQuestions(): Promise<ListQuestionsOutput>;
  answerQuestion(auth: AuthenticatedCredential, input: AnswerQuestionInput): AnswerQuestionResult;
  sweepStaleQuestionsOnce(): void;
  close(): void;
}

export interface ResolvedCallerMetadata {
  readonly ok: true;
  readonly agentId: AgentId | null;
  readonly agentName: string | null;
  readonly provider: PendingQuestion["provider"];
  readonly machineCode: PendingQuestion["machineCode"];
  readonly machineLabel: string | null;
  readonly projectId: PendingQuestion["projectId"];
  readonly projectName: string | null;
  readonly isWorkerRole: boolean;
  readonly sawWaiting: boolean;
}

export function resolveQuestionCallerMetadata(
  identity: Identity,
  input: RegisterQuestionInput,
  boardService: BoardService,
  store: StoragePort,
): ResolvedCallerMetadata | QuestionServiceError {
  if (identity.kind === "standalone_agent") {
    if (input.agentId !== undefined && input.agentId !== identity.agentId) {
      return { ok: false, code: "FORBIDDEN", identity: identity.kind, procedure: "questions.register" };
    }
    const runtime = boardService.getAgentRuntime(identity.agentId);
    const persisted = runtime === null ? store.getAgentRecord(identity.agentId) : null;
    return {
      ok: true,
      agentId: identity.agentId,
      agentName: runtime?.summary.name ?? persisted?.lastName ?? null,
      provider: runtime?.summary.provider ?? persisted?.provider ?? "claude_code",
      machineCode: identity.machineCode,
      machineLabel: runtime?.summary.machineLabel ?? null,
      projectId: runtime?.summary.projectId ?? persisted?.lastProjectId ?? input.projectId ?? null,
      projectName: runtime?.project.name ?? persisted?.lastProjectName ?? null,
      isWorkerRole: input.isWorkerRole === true,
      sawWaiting: runtime?.summary.status === "waiting",
    };
  }
  if (identity.kind === "role") {
    if (input.projectId !== undefined && input.projectId !== identity.projectId) {
      return { ok: false, code: "FORBIDDEN", identity: identity.kind, procedure: "questions.register" };
    }
    const runtime = input.agentId !== undefined ? boardService.getAgentRuntime(input.agentId) : null;
    return {
      ok: true,
      agentId: input.agentId ?? null,
      agentName: runtime?.summary.name ?? identity.role,
      provider: runtime?.summary.provider ?? null,
      machineCode: identity.machineCode,
      machineLabel: runtime?.summary.machineLabel ?? null,
      projectId: identity.projectId,
      projectName: runtime?.project.name ?? null,
      isWorkerRole: identity.role === "worker" || input.isWorkerRole === true,
      sawWaiting: runtime?.summary.status === "waiting",
    };
  }
  return { ok: false, code: "FORBIDDEN", identity: identity.kind, procedure: "questions.register" };
}
