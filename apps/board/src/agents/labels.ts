import type {
  AgentProvider,
  AgentSummary,
  ConversationFallbackReason,
  InterruptOutcome,
  MessageDeliveryState,
  TerminalScreenIncompleteReason,
  ToolCallStatus,
  WaitingKind,
} from "@orca-board/contract";
import { t, type Locale, type LocalizedText } from "@orca-board/i18n";
import { getErrorMessageKey, type BoardApiErrorCode } from "../shared/api-client.ts";
import type { BoardConnectionState } from "./board-store.ts";

export function formatProviderLabel(
  locale: Locale,
  provider: AgentProvider,
): LocalizedText {
  switch (provider) {
    case "claude_code":
      return t(locale, "board.provider_claude_code");
    case "agy":
      return t(locale, "board.provider_agy");
    case "codex":
      return t(locale, "board.provider_codex");
    case "other":
      return t(locale, "board.provider_other");
  }
}

function formatWaitingStatusLabel(
  locale: Locale,
  kind: WaitingKind,
): LocalizedText {
  switch (kind) {
    case "approval":
      return t(locale, "board.status_waiting_approval");
    case "answer":
      return t(locale, "board.status_waiting_answer");
    case "login":
      return t(locale, "board.status_waiting_login");
  }
}

export function formatAgentStatusLabel(
  locale: Locale,
  agent: AgentSummary,
): LocalizedText {
  switch (agent.status) {
    case "waiting":
      return formatWaitingStatusLabel(locale, agent.waitingKind);
    case "working":
      return t(locale, "board.status_working");
    case "new_reply":
      return t(locale, "board.status_new_reply");
    case "error":
      return t(locale, "board.status_error");
    case "idle":
      return t(locale, "board.status_idle");
    case "unreported":
      return t(locale, "board.status_unreported");
  }
}

export function formatConnectionLabel(
  locale: Locale,
  state: BoardConnectionState,
): LocalizedText {
  switch (state) {
    case "connected":
      return t(locale, "board.connection_connected");
    case "reconnecting":
      return t(locale, "board.connection_reconnecting");
    case "offline":
      return t(locale, "board.connection_offline");
    case "idle":
    case "connecting":
      return t(locale, "board.connection_connecting");
  }
}

export function formatDeliveryStateLabel(
  locale: Locale,
  state: MessageDeliveryState,
): LocalizedText {
  switch (state) {
    case "delivered":
      return t(locale, "conversation.delivery_delivered");
    case "read":
      return t(locale, "conversation.delivery_read");
    case "queued":
      return t(locale, "conversation.delivery_queued");
  }
}

export function formatToolStatusLabel(
  locale: Locale,
  status: ToolCallStatus,
): LocalizedText {
  switch (status) {
    case "running":
      return t(locale, "conversation.tool_status_running");
    case "succeeded":
      return t(locale, "conversation.tool_status_succeeded");
    case "failed":
      return t(locale, "conversation.tool_status_failed");
  }
}

export function formatFallbackReasonLabel(
  locale: Locale,
  reason: ConversationFallbackReason,
): LocalizedText {
  switch (reason) {
    case "unreadable_format":
      return t(locale, "conversation.fallback_unreadable");
    case "unsupported_provider":
      return t(locale, "conversation.fallback_unsupported");
    case "file_unavailable":
      return t(locale, "conversation.fallback_unavailable");
  }
}

export function formatTerminalIncompleteLabel(
  locale: Locale,
  reason: TerminalScreenIncompleteReason,
): LocalizedText {
  switch (reason) {
    case "working":
      return t(locale, "conversation.terminal_incomplete_working");
    case "blocked":
      return t(locale, "conversation.terminal_incomplete_blocked");
    case "error":
      return t(locale, "conversation.terminal_incomplete_error");
    case "truncated":
      return t(locale, "conversation.terminal_incomplete_truncated");
  }
}

export function formatInterruptOutcomeLabel(
  locale: Locale,
  outcome: InterruptOutcome,
): LocalizedText {
  switch (outcome) {
    case "interrupted":
      return t(locale, "conversation.stop_outcome_interrupted");
    case "already_idle":
      return t(locale, "conversation.stop_outcome_already_idle");
    case "timed_out":
      return t(locale, "conversation.stop_outcome_timed_out");
  }
}

function formatFrontGateApiError(
  locale: Locale,
  code: BoardApiErrorCode,
): LocalizedText | null {
  if (code === "FRONT_GATE_BLOCK_NOT_FOUND") return t(locale, "blocked.feedback_not_found");
  if (code === "FRONT_GATE_APPROVAL_FORBIDDEN") return t(locale, "blocked.feedback_approval_forbidden");
  if (code === "FRONT_GATE_BLOCK_ALREADY_APPROVED") return t(locale, "blocked.feedback_already_approved");
  if (code === "FRONT_GATE_FINGERPRINT_MISMATCH") return t(locale, "blocked.feedback_fingerprint_mismatch");
  if (code === "GITHUB_ACTION_NOT_ALLOWED") return t(locale, "errors.message.forbidden");
  if (code === "PROJECT_REPO_NOT_REGISTERED") return t(locale, "errors.message.agent_not_found");
  if (code === "FRONT_GATE_SCANNER_UNAVAILABLE" || code === "FRONT_GATE_UPSTREAM_FAILED") {
    return t(locale, "errors.message.backend_unavailable");
  }
  return null;
}

function formatConversationOrQuestionError(
  locale: Locale,
  code: BoardApiErrorCode,
): LocalizedText | null {
  if (code === "TERMINAL_NOT_READY") return t(locale, "conversation.error_terminal_not_ready");
  if (code === "AGENT_STATUS_NOT_SENDABLE") return t(locale, "conversation.error_status_not_sendable");
  if (code === "AGENT_NOT_RUNNING") return t(locale, "conversation.error_agent_not_running");
  if (code === "IMAGE_TOO_LARGE") return t(locale, "conversation.error_image_too_large");
  if (code === "UNSUPPORTED_IMAGE_TYPE") return t(locale, "conversation.error_image_type");
  if (code === "IMAGE_ATTACHMENT_NOT_FOUND") return t(locale, "conversation.error_image_expired");
  if (code === "MACHINE_UNREACHABLE") return t(locale, "conversation.error_machine_unreachable");
  if (
    code === "TERMINAL_NOT_FOUND" ||
    code === "CONVERSATION_SESSION_NOT_FOUND" ||
    code === "CONVERSATION_OUTPUT_NOT_FOUND" ||
    code === "MACHINE_NOT_FOUND"
  ) {
    return t(locale, "conversation.error_not_found");
  }
  if (code === "QUESTION_NOT_FOUND") return t(locale, "questions.feedback_withdrawn");
  if (code === "QUESTION_ALREADY_RESOLVED") return t(locale, "questions.feedback_already_answered");
  if (code === "QUESTION_NOT_ANSWERABLE_ON_BOARD") return t(locale, "questions.error_not_answerable");
  if (code === "BOARD_DEVICE_CREDENTIAL_REQUIRED") return t(locale, "questions.error_board_device_required");
  if (code === "INVALID_QUESTION_ANSWER" || code === "LAUNCH_PROVIDER_UNSUPPORTED") {
    return t(locale, "questions.error_invalid_answer");
  }
  if (code === "AGENT_LAUNCH_FAILED") return t(locale, "errors.message.backend_unavailable");
  if (code === "INVALID_CURSOR") return t(locale, "errors.message.invalid_cursor");
  return null;
}

export function formatBoardApiError(
  locale: Locale,
  code: BoardApiErrorCode,
): LocalizedText {
  const frontGateMsg = formatFrontGateApiError(locale, code);
  if (frontGateMsg !== null) return frontGateMsg;
  const domainMsg = formatConversationOrQuestionError(locale, code);
  if (domainMsg !== null) return domainMsg;
  return t(locale, getErrorMessageKey(code));
}

export function formatByteSizeText(locale: Locale, bytes: number): LocalizedText {
  const size =
    bytes < 1024
      ? `${String(bytes)} B`
      : bytes < 1024 * 1024
        ? `${(bytes / 1024).toFixed(1)} KB`
        : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return t(locale, "conversation.tool_output_bytes", { size });
}
