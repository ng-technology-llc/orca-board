import { isAgentMachineReachable, type AgentSummary } from "@orca-board/contract";
import { t, type Locale, type LocalizedText } from "@orca-board/i18n";
import type { ReactElement } from "react";
import type { ComposerImageItem } from "../image-attachments.ts";

export interface ComposerLockInfo {
  readonly reason: LocalizedText;
  readonly detail: LocalizedText | null;
  readonly showQuestionsShortcut: boolean;
  readonly showTerminalShortcut: boolean;
  readonly showCurrentSessionShortcut: boolean;
}

function getWaitingLockReason(
  locale: Locale,
  kind: "approval" | "answer" | "login",
): LocalizedText {
  if (kind === "approval") return t(locale, "conversation.lock_waiting_approval");
  if (kind === "answer") return t(locale, "conversation.lock_waiting_answer");
  return t(locale, "conversation.lock_waiting_login");
}

export function getComposerLockInfo(
  locale: Locale,
  agent: AgentSummary | null,
  viewingPreviousSession: boolean,
): ComposerLockInfo | null {
  if (viewingPreviousSession) {
    return {
      reason: t(locale, "conversation.lock_previous_session"),
      detail: null,
      showQuestionsShortcut: false,
      showTerminalShortcut: false,
      showCurrentSessionShortcut: true,
    };
  }
  if (agent === null || agent.status === "error") {
    return {
      reason: t(locale, "conversation.lock_error"),
      detail: null,
      showQuestionsShortcut: false,
      showTerminalShortcut: false,
      showCurrentSessionShortcut: false,
    };
  }
  if (!isAgentMachineReachable(agent)) {
    return {
      reason: t(locale, "conversation.lock_unreachable"),
      detail: null,
      showQuestionsShortcut: false,
      showTerminalShortcut: false,
      showCurrentSessionShortcut: false,
    };
  }
  if (agent.status === "waiting") {
    const detail =
      agent.activity !== null && agent.activity.length > 0
        ? t(locale, "conversation.raw_text", { text: agent.activity })
        : null;
    return {
      reason: getWaitingLockReason(locale, agent.waitingKind),
      detail,
      showQuestionsShortcut: true,
      showTerminalShortcut: true,
      showCurrentSessionShortcut: false,
    };
  }
  if (agent.status === "unreported") {
    return {
      reason: t(locale, "conversation.lock_unreported"),
      detail: null,
      showQuestionsShortcut: false,
      showTerminalShortcut: true,
      showCurrentSessionShortcut: false,
    };
  }
  return null;
}

export function ComposerLockBanner(props: {
  readonly locale: Locale;
  readonly lockInfo: ComposerLockInfo;
  readonly onBackToCurrentSession: () => void;
  readonly onOpenTerminalFallback: () => void;
  readonly onOpenQuestions?: () => void;
}): ReactElement {
  return (
    <div
      className="composer-lock-banner"
      data-testid="composer-lock-banner"
      role="status"
    >
      <div className="composer-lock-copy">
        <p className="composer-lock-reason">{props.lockInfo.reason}</p>
        {props.lockInfo.detail !== null ? (
          <p className="composer-lock-detail">{props.lockInfo.detail}</p>
        ) : null}
      </div>
      <div className="composer-lock-actions">
        {props.lockInfo.showQuestionsShortcut &&
        props.onOpenQuestions !== undefined ? (
          <button
            type="button"
            className="primary-button"
            data-testid="composer-go-questions-button"
            onClick={props.onOpenQuestions}
          >
            {t(props.locale, "questions.go_answer_button")}
          </button>
        ) : null}
        {props.lockInfo.showCurrentSessionShortcut ? (
          <button
            type="button"
            className="secondary-button"
            onClick={props.onBackToCurrentSession}
          >
            {t(props.locale, "conversation.back_to_current_session")}
          </button>
        ) : null}
        {props.lockInfo.showTerminalShortcut ? (
          <button
            type="button"
            className="secondary-button"
            onClick={props.onOpenTerminalFallback}
          >
            {t(props.locale, "conversation.view_terminal_screen")}
          </button>
        ) : null}
      </div>
    </div>
  );
}

function ComposerImageChip(props: {
  readonly locale: Locale;
  readonly item: ComposerImageItem;
  readonly disabled: boolean;
  readonly canRetry: boolean;
  readonly onRetry: (localId: string) => void;
  readonly onRemove: (localId: string) => void;
}): ReactElement {
  const { locale, item } = props;
  return (
    <div
      className={`composer-image-chip composer-image-chip--${item.status}`}
      data-testid={`composer-image-${item.localId}`}
    >
      {item.previewDataUrl !== null ? (
        <img
          src={item.previewDataUrl}
          alt={t(locale, "conversation.composer_image_alt", { name: item.name })}
          className="composer-image-thumb"
        />
      ) : null}
      <span className="composer-image-status">
        {item.status === "uploading"
          ? t(locale, "conversation.composer_image_uploading")
          : item.status === "error"
            ? t(locale, "conversation.composer_image_failed")
            : t(locale, "conversation.raw_text", { text: item.name })}
      </span>
      {item.status === "error" ? (
        <button
          type="button"
          className="composer-image-retry"
          data-testid={`composer-image-retry-${item.localId}`}
          disabled={!props.canRetry}
          aria-label={t(locale, "conversation.composer_retry_image_aria", { name: item.name })}
          onClick={() => { props.onRetry(item.localId); }}
        >
          {t(locale, "conversation.composer_retry_upload")}
        </button>
      ) : null}
      <button
        type="button"
        className="composer-image-remove"
        disabled={props.disabled}
        aria-label={t(locale, "conversation.composer_remove_image_aria", { name: item.name })}
        onClick={() => { props.onRemove(item.localId); }}
      >
        <span className="remove-icon" aria-hidden="true" />
      </button>
    </div>
  );
}

export function ComposerImageStrip(props: {
  readonly locale: Locale;
  readonly images: readonly ComposerImageItem[];
  readonly disabled: boolean;
  readonly canRetry: boolean;
  readonly onRetry: (localId: string) => void;
  readonly onRemove: (localId: string) => void;
}): ReactElement | null {
  if (props.images.length === 0) return null;
  return (
    <div className="composer-image-strip" data-testid="composer-image-strip">
      {props.images.map((item) => (
        <ComposerImageChip
          key={item.localId}
          locale={props.locale}
          item={item}
          disabled={props.disabled}
          canRetry={props.canRetry}
          onRetry={props.onRetry}
          onRemove={props.onRemove}
        />
      ))}
    </div>
  );
}
