import type {
  CapabilityName,
  IsolationCheckName,
  IsolationStatusOutput,
} from "@orca-board/contract";
import { t, type Locale, type LocalizedText } from "@orca-board/i18n";
import type { ReactElement } from "react";

export interface IsolationBannerProps {
  readonly locale: Locale;
  readonly isAuthenticated: boolean;
  readonly status: IsolationStatusOutput | null;
  readonly isUnconfirmed: boolean;
  readonly isRechecking: boolean;
  readonly onRecheck: () => void;
}

export function formatIsolationCheckLabel(
  locale: Locale,
  name: IsolationCheckName,
): LocalizedText {
  switch (name) {
    case "owner_home_inaccessible":
      return t(locale, "board.isolation_check_owner_home_inaccessible");
    case "owner_github_credentials_inaccessible":
      return t(locale, "board.isolation_check_owner_github_credentials_inaccessible");
    case "owner_private_words_inaccessible":
      return t(locale, "board.isolation_check_owner_private_words_inaccessible");
    case "owner_herdr_socket_inaccessible":
      return t(locale, "board.isolation_check_owner_herdr_socket_inaccessible");
    case "owner_ssh_agent_inaccessible":
      return t(locale, "board.isolation_check_owner_ssh_agent_inaccessible");
    case "backend_proc_env_inaccessible":
      return t(locale, "board.isolation_check_backend_proc_env_inaccessible");
    case "sudo_denied":
      return t(locale, "board.isolation_check_sudo_denied");
    case "owner_loopback_port_blocked":
      return t(locale, "board.isolation_check_owner_loopback_port_blocked");
    case "lan_and_private_network_blocked":
      return t(locale, "board.isolation_check_lan_and_private_network_blocked");
    case "abstract_unix_sockets_safe":
      return t(locale, "board.isolation_check_abstract_unix_sockets_safe");
    case "public_tmp_hygiene":
      return t(locale, "board.isolation_check_public_tmp_hygiene");
    case "ai_account_no_write_credentials":
      return t(locale, "board.isolation_check_ai_account_no_write_credentials");
    case "linger_active":
      return t(locale, "board.isolation_check_linger_active");
  }
}

function formatFallbackCapabilityLabel(
  locale: Locale,
  name: CapabilityName | null,
): LocalizedText {
  if (name === "network_isolation") {
    return t(locale, "board.isolation_check_network_isolation");
  }
  if (name === "credential_isolation") {
    return t(locale, "board.isolation_check_credential_isolation");
  }
  return t(locale, "board.isolation_check_generic");
}

function collectFailedCheckLabels(
  locale: Locale,
  status: IsolationStatusOutput,
): readonly { readonly key: string; readonly label: LocalizedText }[] {
  const failed = status.checks.filter((item) => item.status === "fail");
  if (failed.length > 0) {
    return failed.map((item) => ({
      key: item.name,
      label: formatIsolationCheckLabel(locale, item.name),
    }));
  }
  if (status.failedCheckName !== null) {
    return [
      {
        key: status.failedCheckName,
        label: formatFallbackCapabilityLabel(locale, status.failedCheckName),
      },
    ];
  }
  return [];
}

function resolveBannerHeadline(
  locale: Locale,
  status: IsolationStatusOutput | null,
  isUnconfirmed: boolean,
  failedCount: number,
): { readonly mode: "unconfirmed" | "check_failed" | "not_configured"; readonly headline: LocalizedText } {
  if (isUnconfirmed || status === null || status.state === "unchecked") {
    return {
      mode: "unconfirmed",
      headline: t(locale, "board.isolation_unconfirmed_banner"),
    };
  }
  if (status.state === "unisolated_check_failed") {
    return {
      mode: "check_failed",
      headline:
        failedCount > 0
          ? t(locale, "board.isolation_check_failed_title", { count: failedCount })
          : t(locale, "board.isolation_check_failed_no_items"),
    };
  }
  return {
    mode: "not_configured",
    headline: t(locale, "board.isolation_not_configured_banner"),
  };
}

export function IsolationBanner(
  props: IsolationBannerProps,
): ReactElement | null {
  if (!props.isAuthenticated) return null;
  const { status, isUnconfirmed } = props;
  if (!isUnconfirmed && status !== null && !status.bannerRed && status.state === "isolated") {
    return null;
  }

  const failedItems =
    !isUnconfirmed && status !== null && status.state === "unisolated_check_failed"
      ? collectFailedCheckLabels(props.locale, status)
      : [];
  const { mode, headline } = resolveBannerHeadline(
    props.locale,
    status,
    isUnconfirmed,
    failedItems.length,
  );

  return (
    <div
      className="alert-banner alert-banner--error isolation-banner"
      role="alert"
      data-testid="isolation-red-banner"
      data-banner-mode={mode}
    >
      <div className="isolation-banner-header">
        <span className="isolation-banner-headline">{headline}</span>
        <button
          type="button"
          className="alert-dismiss-button isolation-recheck-button"
          disabled={props.isRechecking}
          onClick={props.onRecheck}
          data-testid="isolation-recheck-button"
        >
          {props.isRechecking
            ? t(props.locale, "board.isolation_rechecking_button")
            : t(props.locale, "board.isolation_recheck_button")}
        </button>
      </div>
      {failedItems.length > 0 ? (
        <ul className="isolation-banner-list" data-testid="isolation-failed-list">
          {failedItems.map((item) => (
            <li key={item.key} className="isolation-banner-item">
              {item.label}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
