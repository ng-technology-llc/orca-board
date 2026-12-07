import type {
  AgentProvider,
  AgentSummary,
  WaitingKind,
} from "@orca-board/contract";
import { t, type Locale, type LocalizedText } from "@orca-board/i18n";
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
