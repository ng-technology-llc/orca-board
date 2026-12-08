import type { IsolationStatusOutput } from "@orca-board/contract";
import { t, type Locale } from "@orca-board/i18n";
import type { ReactElement } from "react";

export interface IsolationBannerProps {
  readonly locale: Locale;
  readonly status: IsolationStatusOutput | null;
  readonly isRechecking: boolean;
  readonly onRecheck: () => void;
}

export function IsolationBanner(
  props: IsolationBannerProps,
): ReactElement | null {
  const { status } = props;
  if (status === null || !status.bannerRed) return null;

  const firstFailed = status.checks.find((c) => c.status === "fail");
  const failedLabel = firstFailed?.name ?? status.failedCheckName ?? "isolation";
  const message =
    status.state === "unisolated_check_failed"
      ? t(props.locale, "board.isolation_check_failed_banner", {
          check: failedLabel,
        })
      : t(props.locale, "board.isolation_not_configured_banner");

  return (
    <div
      className="alert-banner alert-banner--error"
      role="alert"
      data-testid="isolation-red-banner"
    >
      <span>{message}</span>
      <button
        type="button"
        className="alert-dismiss-button"
        disabled={props.isRechecking}
        onClick={props.onRecheck}
        data-testid="isolation-recheck-button"
      >
        {props.isRechecking
          ? t(props.locale, "board.isolation_rechecking_button")
          : t(props.locale, "board.isolation_recheck_button")}
      </button>
    </div>
  );
}
