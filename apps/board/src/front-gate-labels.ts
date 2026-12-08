import type {
  AgentIsolationMode,
  AgentSummary,
  FrontGateBlockStatus,
  FrontGateBlockedItem,
  FrontGateChannel,
  FrontGateFindingCategory,
  IsolationCheckCode,
  IsolationCheckFailure,
  IsolationCheckParams,
  IsolationCredentialSource,
  IsolationNetworkFamily,
} from "@orca-board/contract";
import { t, type Locale, type LocalizedText } from "@orca-board/i18n";

export function isAgentUnisolated(agent: AgentSummary): boolean {
  return agent.isolationMode !== "ai_account";
}

export function formatAgentUnisolatedHint(
  locale: Locale,
  mode: AgentIsolationMode | undefined,
): LocalizedText {
  return mode === "owner_account_degraded"
    ? t(locale, "board.agent_unisolated_degraded_hint")
    : t(locale, "board.agent_unisolated_manual_hint");
}

function formatIsolationCredentialSource(
  locale: Locale,
  source: IsolationCredentialSource,
): LocalizedText {
  switch (source) {
    case "gh_auth":
      return t(locale, "board.isolation_param_cred_gh_auth");
    case "git_credentials":
      return t(locale, "board.isolation_param_cred_git_credentials");
    case "ssh_key_file":
      return t(locale, "board.isolation_param_cred_ssh_key_file");
    case "ssh_agent_key":
      return t(locale, "board.isolation_param_cred_ssh_agent_key");
  }
}

function formatIsolationNetworkFamily(
  locale: Locale,
  family: IsolationNetworkFamily,
): LocalizedText {
  switch (family) {
    case "ipv4":
      return t(locale, "board.isolation_param_net_ipv4");
    case "ipv6":
      return t(locale, "board.isolation_param_net_ipv6");
    case "both":
      return t(locale, "board.isolation_param_net_both");
  }
}

export function formatIsolationCheckCode(
  locale: Locale,
  code: IsolationCheckCode,
): LocalizedText {
  switch (code) {
    case "owner_home_access":
      return t(locale, "board.isolation_check_owner_home_access");
    case "owner_credentials_access":
      return t(locale, "board.isolation_check_owner_credentials_access");
    case "owner_herdr_access":
      return t(locale, "board.isolation_check_owner_herdr_access");
    case "owner_ssh_agent_access":
      return t(locale, "board.isolation_check_owner_ssh_agent_access");
    case "owner_process_env_access":
      return t(locale, "board.isolation_check_owner_process_env_access");
    case "sudo_escalation_possible":
      return t(locale, "board.isolation_check_sudo_escalation_possible");
    case "loopback_firewall_bypass":
      return t(locale, "board.isolation_check_loopback_firewall_bypass");
    case "lan_firewall_bypass":
      return t(locale, "board.isolation_check_lan_firewall_bypass");
    case "abstract_unix_socket_exposed":
      return t(locale, "board.isolation_check_abstract_unix_socket_exposed");
    case "ai_account_write_credentials":
      return t(locale, "board.isolation_check_ai_account_write_credentials");
    case "linger_disabled":
      return t(locale, "board.isolation_check_linger_disabled");
    case "self_check_probe_failed":
      return t(locale, "board.isolation_check_self_check_probe_failed");
  }
}

function formatIsolationCheckParams(
  locale: Locale,
  params: IsolationCheckParams | undefined,
): string | null {
  if (params === undefined) return null;
  const parts: string[] = [];
  if (params.port !== undefined) {
    parts.push(t(locale, "board.isolation_param_port", { port: params.port }));
  }
  if (params.socketCount !== undefined) {
    parts.push(
      t(locale, "board.isolation_param_socket_count", {
        count: params.socketCount,
      }),
    );
  }
  if (params.credentialSource !== undefined) {
    parts.push(formatIsolationCredentialSource(locale, params.credentialSource));
  }
  if (params.networkFamily !== undefined) {
    parts.push(formatIsolationNetworkFamily(locale, params.networkFamily));
  }
  if (parts.length === 0) return null;
  return parts.join(locale === "zh-CN" ? "、" : ", ");
}

export function formatIsolationCheckFailure(
  locale: Locale,
  failure: IsolationCheckFailure,
): LocalizedText {
  const label = formatIsolationCheckCode(locale, failure.checkCode);
  const detail = formatIsolationCheckParams(locale, failure.params);
  if (detail === null) return label;
  return t(locale, "board.isolation_check_with_detail", { label, detail });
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
