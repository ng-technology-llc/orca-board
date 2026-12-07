import { t, type Locale } from "@orca-board/i18n";
import type { ReactElement } from "react";
import type { BoardConnectionState } from "../board-store.ts";
import { formatConnectionLabel } from "../labels.ts";

export interface BoardHeaderProps {
  readonly locale: Locale;
  readonly isAuthenticated: boolean;
  readonly connectionState: BoardConnectionState;
  readonly totalAgentCount: number;
  readonly waitingAgentCount: number;
  readonly pendingQuestionCount: number;
  readonly isQuestionsOpen: boolean;
  readonly onOpenQuestions: () => void;
  readonly pendingBlockedCount: number;
  readonly isBlockedOpen: boolean;
  readonly onOpenBlocked: () => void;
  readonly onToggleLocale: () => void;
}

function QuestionsNavButton(props: {
  readonly locale: Locale;
  readonly pendingQuestionCount: number;
  readonly isQuestionsOpen: boolean;
  readonly onOpenQuestions: () => void;
}): ReactElement {
  return (
    <button
      type="button"
      className={`secondary-button nav-questions-button${
        props.isQuestionsOpen ? " secondary-button--active" : ""
      }${props.pendingQuestionCount > 0 ? " nav-questions-button--pending" : ""}`}
      data-testid="nav-questions-button"
      aria-label={t(props.locale, "questions.nav_button_aria")}
      aria-pressed={props.isQuestionsOpen}
      onClick={props.onOpenQuestions}
    >
      <span>{t(props.locale, "questions.nav_button")}</span>
      {props.pendingQuestionCount > 0 ? (
        <span className="nav-questions-badge" data-testid="nav-questions-count">
          {t(props.locale, "questions.nav_count", {
            count: props.pendingQuestionCount,
          })}
        </span>
      ) : null}
    </button>
  );
}

function BlockedNavButton(props: {
  readonly locale: Locale;
  readonly pendingBlockedCount: number;
  readonly isBlockedOpen: boolean;
  readonly onOpenBlocked: () => void;
}): ReactElement {
  return (
    <button
      type="button"
      className={`secondary-button nav-blocked-button${
        props.isBlockedOpen ? " secondary-button--active" : ""
      }${props.pendingBlockedCount > 0 ? " nav-blocked-button--pending" : ""}`}
      data-testid="nav-blocked-button"
      aria-label={t(props.locale, "blocked.nav_button_aria")}
      aria-pressed={props.isBlockedOpen}
      onClick={props.onOpenBlocked}
    >
      <span>{t(props.locale, "blocked.nav_button")}</span>
      {props.pendingBlockedCount > 0 ? (
        <span className="nav-blocked-badge" data-testid="nav-blocked-count">
          {t(props.locale, "blocked.nav_count", {
            count: props.pendingBlockedCount,
          })}
        </span>
      ) : null}
    </button>
  );
}

function BoardAuthenticatedActions(props: BoardHeaderProps): ReactElement {
  return (
    <>
      <div className="board-summary-pills" data-testid="board-summary">
        {props.waitingAgentCount > 0 ? (
          <span className="summary-pill summary-pill--waiting" data-testid="waiting-count">
            {t(props.locale, "board.summary_waiting", { count: props.waitingAgentCount })}
          </span>
        ) : null}
        <span className="summary-pill" data-testid="total-count">
          {t(props.locale, "board.summary_total", { count: props.totalAgentCount })}
        </span>
      </div>
      <QuestionsNavButton
        locale={props.locale}
        pendingQuestionCount={props.pendingQuestionCount}
        isQuestionsOpen={props.isQuestionsOpen}
        onOpenQuestions={props.onOpenQuestions}
      />
      <BlockedNavButton
        locale={props.locale}
        pendingBlockedCount={props.pendingBlockedCount}
        isBlockedOpen={props.isBlockedOpen}
        onOpenBlocked={props.onOpenBlocked}
      />
    </>
  );
}

export function BoardHeader(props: BoardHeaderProps): ReactElement {
  const switchLabel =
    props.locale === "zh-CN"
      ? t(props.locale, "board.locale_switch_to_en")
      : t(props.locale, "board.locale_switch_to_zh");

  return (
    <header className="board-header">
      <div className="board-header-brand">
        <span className="board-brand-mark" aria-hidden="true" />
        <h1 className="board-title">{t(props.locale, "board.app_title")}</h1>
        {props.isAuthenticated ? (
          <span
            className={`connection-pill connection-pill--${props.connectionState}`}
            data-testid="connection-status"
          >
            <span className="connection-dot" aria-hidden="true" />
            {formatConnectionLabel(props.locale, props.connectionState)}
          </span>
        ) : null}
      </div>
      <div className="board-header-actions">
        {props.isAuthenticated ? <BoardAuthenticatedActions {...props} /> : null}
        <div className="board-header-slot" data-slot="future-header-actions" />
        <button
          type="button"
          className="locale-button"
          data-testid="locale-toggle"
          aria-label={t(props.locale, "board.locale_toggle_aria")}
          onClick={props.onToggleLocale}
        >
          {switchLabel}
        </button>
      </div>
    </header>
  );
}
