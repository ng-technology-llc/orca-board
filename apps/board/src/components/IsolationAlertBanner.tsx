import type {
  GetIsolationStatusOutput,
  MachineIsolationStatus,
} from "@orca-board/contract";
import { t, type Locale } from "@orca-board/i18n";
import type { ReactElement } from "react";

export interface IsolationAlertBannerProps {
  readonly locale: Locale;
  readonly isolationStatus: GetIsolationStatusOutput | null;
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
        return machine.failedChecks.map((check) => (
          <li
            key={`${machine.machineCode}:${check.checkName}`}
            className="isolation-alert-check-item"
          >
            <span className="isolation-alert-machine">
              {t(props.locale, "board.isolation_machine_label", {
                machine: label,
              })}
            </span>
            <span className="isolation-alert-check-detail">
              {t(props.locale, "board.isolation_failed_check_item", {
                checkName: check.checkName,
                summary: check.summary,
              })}
            </span>
          </li>
        ));
      })}
    </ul>
  );
}

/**
 * Persistent, non-dismissible critical red banner displayed whenever AI account
 * isolation is unavailable (`no_ai_account`) or fails self-check
 * (`self_check_failed`) per ADR 0018 and decisions #52/#55.
 */
export function IsolationAlertBanner(
  props: IsolationAlertBannerProps,
): ReactElement | null {
  const { locale, isolationStatus } = props;
  if (isolationStatus === null || isolationStatus.overallState === "isolated") {
    return null;
  }

  const isSelfCheckFailed = isolationStatus.overallState === "self_check_failed";

  return (
    <section
      className="isolation-alert-banner"
      role="alert"
      aria-live="assertive"
      data-testid="isolation-alert-banner"
      data-isolation-state={isolationStatus.overallState}
    >
      <div className="isolation-alert-header">
        <span className="isolation-alert-dot" aria-hidden="true" />
        <strong className="isolation-alert-title" data-testid="isolation-alert-title">
          {isSelfCheckFailed
            ? t(locale, "board.isolation_self_check_failed_title")
            : t(locale, "board.isolation_no_account_title")}
        </strong>
      </div>
      <p className="isolation-alert-body" data-testid="isolation-alert-body">
        {isSelfCheckFailed
          ? t(locale, "board.isolation_self_check_failed_body")
          : t(locale, "board.isolation_no_account_body")}
      </p>
      {isSelfCheckFailed ? (
        <FailedMachineChecksList
          locale={locale}
          machines={isolationStatus.machines}
        />
      ) : null}
    </section>
  );
}
