import type { ProjectGroup, ProjectId } from "@orca-board/contract";
import { t, type Locale, type LocalizedText } from "@orca-board/i18n";
import type { ReactElement } from "react";
import type {
  FrontGateFeedbackNotice,
  FrontGateFilterStatus,
} from "./front-gate-store.ts";
import { formatBoardApiError } from "../agents/labels.ts";
import type { FrontGateController } from "./use-front-gate.ts";
import { BlockedItemCard } from "./BlockedItemCard.tsx";

export interface BlockedListViewProps {
  readonly locale: Locale;
  readonly controller: FrontGateController;
  readonly projects: readonly ProjectGroup[];
  readonly referenceNowMs: number;
  readonly onBack: () => void;
}

function formatFeedbackMessage(
  locale: Locale,
  feedback: FrontGateFeedbackNotice,
): LocalizedText {
  switch (feedback.kind) {
    case "approved":
      return t(locale, "blocked.feedback_approved");
    case "already_approved":
      return t(locale, "blocked.feedback_already_approved");
    case "fingerprint_mismatch":
      return t(locale, "blocked.feedback_fingerprint_mismatch");
    case "not_found":
      return t(locale, "blocked.feedback_not_found");
    case "approval_forbidden":
      return t(locale, "blocked.feedback_approval_forbidden");
    case "board_device_required":
      return t(locale, "blocked.feedback_board_device_required");
    case "error":
      return formatBoardApiError(locale, feedback.errorCode);
  }
}

function feedbackTone(
  feedback: FrontGateFeedbackNotice,
): "info" | "warning" | "error" {
  if (feedback.kind === "approved") return "info";
  if (
    feedback.kind === "error" ||
    feedback.kind === "approval_forbidden" ||
    feedback.kind === "board_device_required"
  ) {
    return "error";
  }
  return "warning";
}

function resolveProjectNameMap(
  projects: readonly ProjectGroup[],
): ReadonlyMap<ProjectId, string> {
  const map = new Map<ProjectId, string>();
  for (const group of projects) {
    map.set(group.id, group.name);
  }
  return map;
}

function BlockedFilterButtons(props: {
  readonly locale: Locale;
  readonly filterStatus: FrontGateFilterStatus;
  readonly onSelectFilter: (status: FrontGateFilterStatus) => void;
}): ReactElement {
  const { locale, filterStatus, onSelectFilter } = props;
  return (
    <div className="blocked-filter-group">
      <button
        type="button"
        className={`secondary-button${filterStatus === "pending" ? " secondary-button--active" : ""}`}
        data-testid="blocked-filter-pending"
        aria-pressed={filterStatus === "pending"}
        onClick={() => { onSelectFilter("pending"); }}
      >
        {t(locale, "blocked.filter_pending")}
      </button>
      <button
        type="button"
        className={`secondary-button${filterStatus === "all" ? " secondary-button--active" : ""}`}
        data-testid="blocked-filter-all"
        aria-pressed={filterStatus === "all"}
        onClick={() => { onSelectFilter("all"); }}
      >
        {t(locale, "blocked.filter_all")}
      </button>
    </div>
  );
}

function BlockedListHeader(props: {
  readonly locale: Locale;
  readonly pendingCount: number;
  readonly filterStatus: FrontGateFilterStatus;
  readonly isLoading: boolean;
  readonly onBack: () => void;
  readonly onSelectFilter: (status: FrontGateFilterStatus) => void;
  readonly onRefresh: () => void;
}): ReactElement {
  const { locale, pendingCount, filterStatus, isLoading } = props;
  return (
    <header className="detail-header blocked-list-header">
      <div className="detail-header-left">
        <button type="button" className="detail-back-button" data-testid="detail-back-button" onClick={props.onBack}>
          {t(locale, "board.back_to_list")}
        </button>
        <div className="blocked-list-title-group">
          <h2 className="detail-title">{t(locale, "blocked.view_title")}</h2>
          <span className="summary-pill summary-pill--danger" data-testid="blocked-pending-badge">
            {t(locale, "blocked.pending_badge", { count: pendingCount })}
          </span>
        </div>
      </div>
      <div className="detail-header-right blocked-header-controls">
        <BlockedFilterButtons locale={locale} filterStatus={filterStatus} onSelectFilter={props.onSelectFilter} />
        <button type="button" className="secondary-button" data-testid="blocked-refresh-button" disabled={isLoading} onClick={props.onRefresh}>
          {isLoading ? t(locale, "blocked.refreshing_button") : t(locale, "blocked.refresh_button")}
        </button>
      </div>
    </header>
  );
}

function BlockedListBanners(props: {
  readonly locale: Locale;
  readonly controller: FrontGateController;
}): ReactElement {
  const { locale, controller } = props;
  const { feedback, blockedErrorCode } = controller.snapshot;
  return (
    <>
      <div
        className="detail-notice detail-notice--info blocked-privacy-notice"
        data-testid="blocked-privacy-notice"
      >
        <span>{t(locale, "blocked.privacy_notice")}</span>
      </div>
      {feedback !== null ? (
        <div
          className={`detail-notice detail-notice--${feedbackTone(feedback)}`}
          data-testid="blocked-feedback-banner"
          role={feedbackTone(feedback) === "error" ? "alert" : "status"}
        >
          <span>{formatFeedbackMessage(locale, feedback)}</span>
          <button
            type="button"
            className="secondary-button"
            data-testid="blocked-feedback-dismiss"
            onClick={controller.dismissFeedback}
          >
            {t(locale, "blocked.feedback_dismiss")}
          </button>
        </div>
      ) : null}
      {blockedErrorCode !== null ? (
        <div
          className="detail-notice detail-notice--error"
          data-testid="blocked-error-banner"
          role="alert"
        >
          <span>{formatBoardApiError(locale, blockedErrorCode)}</span>
          <button
            type="button"
            className="secondary-button"
            onClick={controller.refreshBlocked}
          >
            {t(locale, "blocked.refresh_button")}
          </button>
        </div>
      ) : null}
    </>
  );
}

export function BlockedListView(props: BlockedListViewProps): ReactElement {
  const { locale, controller, projects, referenceNowMs, onBack } = props;
  const { snapshot } = controller;
  const projectNames = resolveProjectNameMap(projects);

  return (
    <section className="blocked-list-view" data-testid="blocked-list-view">
      <BlockedListHeader
        locale={locale}
        pendingCount={snapshot.pendingCount}
        filterStatus={snapshot.filterStatus}
        isLoading={snapshot.isLoadingBlocked}
        onBack={onBack}
        onSelectFilter={controller.setFilterStatus}
        onRefresh={controller.refreshBlocked}
      />
      <BlockedListBanners locale={locale} controller={controller} />
      <div className="blocked-list-scroll">
        {!snapshot.hasLoadedBlocked && snapshot.isLoadingBlocked ? (
          <div className="question-empty-state" data-testid="blocked-loading">
            <p className="state-card-body">{t(locale, "blocked.loading")}</p>
          </div>
        ) : snapshot.items.length === 0 ? (
          <div className="question-empty-state" data-testid="blocked-empty">
            <h3 className="state-card-title">{t(locale, "blocked.empty_title")}</h3>
            <p className="state-card-body">{t(locale, "blocked.empty_body")}</p>
          </div>
        ) : (
          <div className="blocked-cards-list" data-testid="blocked-cards-list">
            {snapshot.items.map((item) => (
              <BlockedItemCard
                key={item.id}
                locale={locale}
                item={item}
                projectName={
                  item.projectId !== null
                    ? (projectNames.get(item.projectId) ?? null)
                    : null
                }
                referenceNowMs={referenceNowMs}
                isApproving={snapshot.approvingIds.has(item.id)}
                onApprove={controller.approveBlocked}
              />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
