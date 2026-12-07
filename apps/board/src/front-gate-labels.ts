import type {
  AgentIsolationMode,
  AgentSummary,
  FrontGateBlockStatus,
  FrontGateBlockedItem,
  FrontGateChannel,
  FrontGateFindingCategory,
} from "@orca-board/contract";
import { t, type Locale, type LocalizedText } from "@orca-board/i18n";

export function isAgentUnisolated(agent: AgentSummary): boolean {
  return (
    agent.isolationMode === "owner_account_manual" ||
    agent.isolationMode === "owner_account_degraded"
  );
}

export function formatAgentUnisolatedHint(
  locale: Locale,
  mode: AgentIsolationMode,
): LocalizedText {
  return mode === "owner_account_degraded"
    ? t(locale, "board.agent_unisolated_degraded_hint")
    : t(locale, "board.agent_unisolated_manual_hint");
}

export function hasSecretFinding(item: FrontGateBlockedItem): boolean {
  return item.findings.some((finding) => finding.category === "secret");
}

export function isBlockedItemApprovable(item: FrontGateBlockedItem): boolean {
  return (
    item.status === "pending" &&
    item.allowable &&
    item.findings.every(
      (finding) => finding.allowable && finding.category !== "secret",
    )
  );
}

export function formatFrontGateChannelLabel(
  locale: Locale,
  channel: FrontGateChannel,
): LocalizedText {
  switch (channel) {
    case "git_push":
      return t(locale, "blocked.channel_git_push");
    case "github_write":
      return t(locale, "blocked.channel_github_write");
    case "research_write":
      return t(locale, "blocked.channel_research_write");
  }
}

export function formatBlockedStatusLabel(
  locale: Locale,
  status: FrontGateBlockStatus,
): LocalizedText {
  switch (status) {
    case "pending":
      return t(locale, "blocked.status_pending");
    case "approved":
      return t(locale, "blocked.status_approved");
    case "consumed":
      return t(locale, "blocked.status_consumed");
  }
}

export function formatFindingCategoryLabel(
  locale: Locale,
  category: FrontGateFindingCategory,
): LocalizedText {
  switch (category) {
    case "secret":
      return t(locale, "blocked.category_secret");
    case "private_word":
      return t(locale, "blocked.category_private_word");
    case "owner_quote":
      return t(locale, "blocked.category_owner_quote");
    case "home_path_or_hostname":
      return t(locale, "blocked.category_home_path_or_hostname");
    case "email":
      return t(locale, "blocked.category_email");
    case "protected_workflow_or_check_config":
      return t(locale, "blocked.category_protected_workflow_or_check_config");
    case "git_disallowed_ref":
      return t(locale, "blocked.category_git_disallowed_ref");
    case "git_protected_branch":
      return t(locale, "blocked.category_git_protected_branch");
    case "git_invalid_author":
      return t(locale, "blocked.category_git_invalid_author");
    case "git_disallowed_submodule":
      return t(locale, "blocked.category_git_disallowed_submodule");
    case "git_disallowed_lfs":
      return t(locale, "blocked.category_git_disallowed_lfs");
    case "git_large_binary":
      return t(locale, "blocked.category_git_large_binary");
    case "git_invalid_bundle":
      return t(locale, "blocked.category_git_invalid_bundle");
  }
}
