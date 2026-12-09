import type { ErrorMap } from "@orpc/contract";
import { z } from "zod";
import { QuestionIdSchema } from "./question-identifiers.ts";

export const SEGMENT5_ERROR_CODES = [
  "QUESTION_NOT_FOUND",
  "QUESTION_ALREADY_RESOLVED",
  "QUESTION_NOT_ANSWERABLE_ON_BOARD",
  "BOARD_DEVICE_CREDENTIAL_REQUIRED",
  "INVALID_QUESTION_ANSWER",
  "LAUNCH_PROVIDER_UNSUPPORTED",
  "MACHINE_NOT_FOUND",
  "AGENT_LAUNCH_FAILED",
] as const;
export type Segment5ErrorCode = (typeof SEGMENT5_ERROR_CODES)[number];

export const SEGMENT5_AI_HINT_CODES = [
  "reregister_question",
  "refresh_questions",
  "answer_in_terminal",
  "use_paired_board_device",
  "verify_machine_target",
] as const;
export type Segment5AiHintCode = (typeof SEGMENT5_AI_HINT_CODES)[number];

export const SEGMENT5_ERROR_MESSAGE_I18N_KEYS = {
  QUESTION_NOT_FOUND: "errors.message.question_not_found",
  QUESTION_ALREADY_RESOLVED: "errors.message.question_already_resolved",
  QUESTION_NOT_ANSWERABLE_ON_BOARD:
    "errors.message.question_not_answerable_on_board",
  BOARD_DEVICE_CREDENTIAL_REQUIRED:
    "errors.message.board_device_credential_required",
  INVALID_QUESTION_ANSWER: "errors.message.invalid_question_answer",
  LAUNCH_PROVIDER_UNSUPPORTED: "errors.message.launch_provider_unsupported",
  MACHINE_NOT_FOUND: "errors.message.machine_not_found",
  AGENT_LAUNCH_FAILED: "errors.message.agent_launch_failed",
} as const satisfies Readonly<
  Record<Segment5ErrorCode, `errors.message.${string}`>
>;

export const SEGMENT5_AI_HINT_I18N_KEYS = {
  reregister_question: "errors.hint.reregister_question",
  refresh_questions: "errors.hint.refresh_questions",
  answer_in_terminal: "errors.hint.answer_in_terminal",
  use_paired_board_device: "errors.hint.use_paired_board_device",
  verify_machine_target: "errors.hint.verify_machine_target",
} as const satisfies Readonly<
  Record<Segment5AiHintCode, `errors.hint.${string}`>
>;

export const SEGMENT5_ERROR_EXIT_CATEGORIES = {
  QUESTION_NOT_FOUND: "error",
  QUESTION_ALREADY_RESOLVED: "error",
  QUESTION_NOT_ANSWERABLE_ON_BOARD: "error",
  BOARD_DEVICE_CREDENTIAL_REQUIRED: "auth",
  INVALID_QUESTION_ANSWER: "usage",
  LAUNCH_PROVIDER_UNSUPPORTED: "usage",
  MACHINE_NOT_FOUND: "error",
  AGENT_LAUNCH_FAILED: "backend_error",
} as const;

export const QuestionNotFoundErrorDataSchema = z.strictObject({
  params: z.strictObject({ questionId: QuestionIdSchema }),
  retryable: z.literal(false),
  aiHint: z.literal("reregister_question"),
});

export const QUESTION_NOT_FOUND_ERROR = {
  QUESTION_NOT_FOUND: {
    status: 404,
    message: "QUESTION_NOT_FOUND",
    data: QuestionNotFoundErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const QuestionAlreadyResolvedErrorDataSchema = z.strictObject({
  params: z.strictObject({
    questionId: QuestionIdSchema,
    status: z.enum(["answered", "cancelled"]),
  }),
  retryable: z.literal(false),
  aiHint: z.literal("refresh_questions"),
});

export const QUESTION_ALREADY_RESOLVED_ERROR = {
  QUESTION_ALREADY_RESOLVED: {
    status: 409,
    message: "QUESTION_ALREADY_RESOLVED",
    data: QuestionAlreadyResolvedErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const QuestionNotAnswerableOnBoardErrorDataSchema = z.strictObject({
  params: z.strictObject({
    questionId: QuestionIdSchema,
    reason: z.enum(["observed_terminal_only", "login_on_machine"]),
  }),
  retryable: z.literal(false),
  aiHint: z.literal("answer_in_terminal"),
});

export const QUESTION_NOT_ANSWERABLE_ON_BOARD_ERROR = {
  QUESTION_NOT_ANSWERABLE_ON_BOARD: {
    status: 409,
    message: "QUESTION_NOT_ANSWERABLE_ON_BOARD",
    data: QuestionNotAnswerableOnBoardErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const BoardDeviceCredentialRequiredErrorDataSchema = z.strictObject({
  params: z.strictObject({
    procedure: z.string().min(1),
  }),
  retryable: z.literal(false),
  aiHint: z.literal("use_paired_board_device"),
});

export const BOARD_DEVICE_CREDENTIAL_REQUIRED_ERROR = {
  BOARD_DEVICE_CREDENTIAL_REQUIRED: {
    status: 403,
    message: "BOARD_DEVICE_CREDENTIAL_REQUIRED",
    data: BoardDeviceCredentialRequiredErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const InvalidQuestionAnswerErrorDataSchema = z.strictObject({
  params: z.strictObject({
    questionId: QuestionIdSchema,
    reason: z.string().min(1).max(200),
  }),
  retryable: z.literal(false),
  aiHint: z.literal("fix_input"),
});

export const INVALID_QUESTION_ANSWER_ERROR = {
  INVALID_QUESTION_ANSWER: {
    status: 400,
    message: "INVALID_QUESTION_ANSWER",
    data: InvalidQuestionAnswerErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const LaunchProviderUnsupportedErrorDataSchema = z.strictObject({
  params: z.strictObject({
    provider: z.string().min(1).max(64),
  }),
  retryable: z.literal(false),
  aiHint: z.literal("fix_input"),
});

export const LAUNCH_PROVIDER_UNSUPPORTED_ERROR = {
  LAUNCH_PROVIDER_UNSUPPORTED: {
    status: 400,
    message: "LAUNCH_PROVIDER_UNSUPPORTED",
    data: LaunchProviderUnsupportedErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const MachineNotFoundErrorDataSchema = z.strictObject({
  params: z.strictObject({
    machine: z.string().min(1).max(120),
  }),
  retryable: z.literal(false),
  aiHint: z.literal("verify_machine_target"),
});

export const MACHINE_NOT_FOUND_ERROR = {
  MACHINE_NOT_FOUND: {
    status: 404,
    message: "MACHINE_NOT_FOUND",
    data: MachineNotFoundErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const AgentLaunchFailedErrorDataSchema = z.strictObject({
  params: z.strictObject({
    reason: z.string().min(1).max(200),
  }),
  retryable: z.literal(true),
  aiHint: z.literal("retry_with_backoff"),
});

export const AGENT_LAUNCH_FAILED_ERROR = {
  AGENT_LAUNCH_FAILED: {
    status: 502,
    message: "AGENT_LAUNCH_FAILED",
    data: AgentLaunchFailedErrorDataSchema,
  },
} as const satisfies ErrorMap;
