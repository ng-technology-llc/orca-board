import type { AgentLaunchError } from "../service/agent-launch-service.ts";
import type { QuestionServiceError } from "../service/question-service.ts";
import { buildOrpcError } from "./segment3-handlers.ts";

export function throwQuestionServiceError(err: QuestionServiceError): never {
  switch (err.code) {
    case "FORBIDDEN":
      throw buildOrpcError(
        "FORBIDDEN",
        403,
        { identity: err.identity, procedure: err.procedure },
        false,
        "request_owner_action",
      );
    case "AGENT_NOT_FOUND":
      throw buildOrpcError(
        "AGENT_NOT_FOUND",
        404,
        { agentId: err.agentId },
        false,
        "verify_agent_id",
      );
    case "QUESTION_NOT_FOUND":
      throw buildOrpcError(
        "QUESTION_NOT_FOUND",
        404,
        { questionId: err.questionId },
        false,
        "reregister_question",
      );
    case "QUESTION_ALREADY_RESOLVED":
      throw buildOrpcError(
        "QUESTION_ALREADY_RESOLVED",
        409,
        { questionId: err.questionId, status: err.status },
        false,
        "refresh_questions",
      );
    case "QUESTION_NOT_ANSWERABLE_ON_BOARD":
      throw buildOrpcError(
        "QUESTION_NOT_ANSWERABLE_ON_BOARD",
        409,
        { questionId: err.questionId, reason: err.reason },
        false,
        "answer_in_terminal",
      );
    case "BOARD_DEVICE_CREDENTIAL_REQUIRED":
      throw buildOrpcError(
        "BOARD_DEVICE_CREDENTIAL_REQUIRED",
        403,
        { procedure: err.procedure },
        false,
        "use_paired_board_device",
      );
    case "INVALID_QUESTION_ANSWER":
      throw buildOrpcError(
        "INVALID_QUESTION_ANSWER",
        400,
        { questionId: err.questionId, reason: err.reason },
        false,
        "fix_input",
      );
  }
}

export function throwAgentLaunchError(err: AgentLaunchError): never {
  switch (err.code) {
    case "LAUNCH_PROVIDER_UNSUPPORTED":
      throw buildOrpcError(
        "LAUNCH_PROVIDER_UNSUPPORTED",
        400,
        { provider: err.provider },
        false,
        "fix_input",
      );
    case "MACHINE_NOT_FOUND":
      throw buildOrpcError(
        "MACHINE_NOT_FOUND",
        404,
        { machine: err.machine },
        false,
        "verify_machine_target",
      );
    case "MACHINE_UNREACHABLE":
      throw buildOrpcError(
        "MACHINE_UNREACHABLE",
        503,
        { machineCode: err.machineCode },
        true,
        "retry_with_backoff",
      );
    case "AGENT_LAUNCH_FAILED":
      throw buildOrpcError(
        "AGENT_LAUNCH_FAILED",
        502,
        { reason: err.reason },
        true,
        "retry_with_backoff",
      );
  }
}
