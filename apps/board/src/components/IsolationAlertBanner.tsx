import type {
  GetIsolationStatusOutput,
  IsolationState,
  MachineIsolationStatus,
} from "@orca-board/contract";
import { t, type Locale, type LocalizedText } from "@orca-board/i18n";
import type { ReactElement } from "react";
import type { BoardApiErrorCode } from "../api-client.ts";
import { formatIsolationCheckFailure } from "../front-gate-labels.ts";

export interface IsolationAlertBannerProps {
  readonly locale: Locale;
  readonly isolationStatus: GetIsolationStatusOutput | null;
  readonly hasLoadedIsolation: boolean;
  readonly isLoadingIsolation: boolean;
  readonly isolationErrorCode: BoardApiErrorCode | null;
  readonly isolationHintState: IsolationState | null;
  readonly onRetry: () => void;
}

type BannerDisplayState =
  | "self_check_failed"
  | "no_ai_account"
  | "unverifiable";

function resolveBannerState(
  props: IsolationAlertBannerProps,
): BannerDisplayState | null {
  const {
    isolationStatus,
    hasLoadedIsolation,
    isolationErrorCode,
    isolationHintState,
  } = props;
  if (
    isolationHintState === "self_check_failed" ||
    isolationStatus?.overallState === "self_check_failed"
  ) {
    return "self_check_failed";
  }
  if (
    isolationHintState === "no_ai_account" ||
    isolationStatus?.overallState === "no_ai_account"
  ) {
    return "no_ai_account";
  }
  if (
    isolationErrorCode !== null ||
    !hasLoadedIsolation ||
    isolationStatus === null
  ) {
    return "unverifiable";
  }
  return null;
}

function getBannerTitle(
  locale: Locale,
  state: BannerDisplayState,
): LocalizedText {
  switch (state) {
    case "self_check_failed":
      return t(locale, "board.isolation_self_check_failed_title");
    case "no_ai_account":
      return t(locale, "board.isolation_no_account_title");
    case "unverifiable":
      return t(locale, "board.isolation_unverifiable_title");
  }
}

function getBannerBody(
  locale: Locale,
  state: BannerDisplayState,
): LocalizedText {
  switch (state) {
    case "self_check_failed":
      return t(locale, "board.isolation_self_check_failed_body");
    case "no_ai_account":
      return t(locale, "board.isolation_no_account_body");
    case "unverifiable":
      return t(locale, "board.isolation_unverifiable_body");
  }
}

function FailedMachineChecksList(props: {
  readonly locale: Locale;
  readonly machines: readonly MachineIsolationStatus[];
}): ReactElement | null {
  const failing = props.machines.filter(
    (machine) =>
      machine.state === "self_check_failed" && machine.failedChecks.length > 0,
  );
  if (failing.length === 0) return null;
  return (
    <ul
      className="isolation-alert-checks"
      data-testid="isolation-failed-checks-list"
    >
      {failing.flatMap((machine) => {
        const label = machine.machineLabel ?? machine.machineCode;
        return machine.failedChecks.map((check, index) => (
          <li
            key={`${machine.machineCode}:${check.checkCode}:${String(index)}`}
            className="isolation-alert-check-item"
          >
            <span className="isolation-alert-machine">
              {t(props.locale, "board.isolation_machine_label", {
                machine: label,
              })}
            </span>
            <span className="isolation-alert-check-detail">
              {formatIsolationCheckFailure(props.locale, check)}
            </span>
          </li>
        ));
      })}
    </ul>
  );
}

/**
 * Persistent, non-dismissible fail-closed red banner displayed whenever AI
 * account isolation is unavailable (`no_ai_account`), fails self-check
 * (`self_check_failed`), or cannot be verified (`unverifiable`).
 */
export function IsolationAlertBanner(
  props: IsolationAlertBannerProps,
): ReactElement | null {
  const bannerState = resolveBannerState(props);
  if (bannerState === null) return null;

  const { locale, isolationStatus, isLoadingIsolation, isolationErrorCode, onRetry } = props;
  const showRetryRow = isolationErrorCode !== null || bannerState === "unverifiable";

  return (
    <section
      className="isolation-alert-banner"
      role="alert"
      aria-live="assertive"
      data-testid="isolation-alert-banner"
      data-isolation-state={bannerState}
    >
      <div className="isolation-alert-header">
        <span className="isolation-alert-dot" aria-hidden="true" />
        <strong className="isolation-alert-title" data-testid="isolation-alert-title">
          {getBannerTitle(locale, bannerState)}
        </strong>
      </div>
      <p className="isolation-alert-body" data-testid="isolation-alert-body">
        {getBannerBody(locale, bannerState)}
      </p>
      {showRetryRow ? (
        <div className="isolation-alert-retry-row">
          {bannerState !== "unverifiable" && isolationErrorCode !== null ? (
            <span
              className="isolation-alert-retry-note"
              data-testid="isolation-refresh-failed-note"
            >
              {t(locale, "board.isolation_refresh_failed_note")}
            </span>
          ) : null}
          <button
            type="button"
            className="secondary-button isolation-alert-retry-button"
            data-testid="isolation-retry-button"
            disabled={isLoadingIsolation}
            onClick={onRetry}
          >
            {isLoadingIsolation
              ? t(locale, "board.isolation_retrying_button")
              : t(locale, "board.isolation_retry_button")}
          </button>
        </div>
      ) : null}
      {bannerState === "self_check_failed" && isolationStatus !== null ? (
        <FailedMachineChecksList
          locale={locale}
          machines={isolationStatus.machines}
        />
      ) : null}
    </section>
  );
}
