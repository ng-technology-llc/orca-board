import { isAgentMachineReachable, type AgentSummary } from "@orca-board/contract";
import { t, type Locale, type LocalizedText } from "@orca-board/i18n";
import type { ReactElement } from "react";
import type { ComposerImageItem } from "../image-attachments.ts";

export interface ComposerLockInfo {
  readonly reason: LocalizedText;
  readonly detail: LocalizedText | null;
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
      showTerminalShortcut: false,
      showCurrentSessionShortcut: true,
    };
  }
  if (agent === null || agent.status === "error") {
    return {
      reason: t(locale, "conversation.lock_error"),
      detail: null,
      showTerminalShortcut: false,
      showCurrentSessionShortcut: false,
    };
  }
  if (!isAgentMachineReachable(agent)) {
    return {
      reason: t(locale, "conversation.lock_unreachable"),
      detail: null,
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
      showTerminalShortcut: true,
      showCurrentSessionShortcut: false,
    };
  }
  if (agent.status === "unreported") {
    return {
      reason: t(locale, "conversation.lock_unreported"),
      detail: null,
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

export function ComposerImageStrip(props: {
  readonly locale: Locale;
  readonly images: readonly ComposerImageItem[];
  readonly disabled: boolean;
  readonly onRemove: (localId: string) => void;
}): ReactElement | null {
  if (props.images.length === 0) return null;
  return (
    <div className="composer-image-strip" data-testid="composer-image-strip">
      {props.images.map((item) => (
        <div
          key={item.localId}
          className={`composer-image-chip composer-image-chip--${item.status}`}
          data-testid={`composer-image-${item.localId}`}
        >
          {item.previewDataUrl !== null ? (
            <img
              src={item.previewDataUrl}
              alt={t(props.locale, "conversation.composer_image_alt", {
                name: item.name,
              })}
              className="composer-image-thumb"
            />
          ) : null}
          <span className="composer-image-status">
            {item.status === "uploading"
              ? t(props.locale, "conversation.composer_image_uploading")
              : item.status === "error"
                ? t(props.locale, "conversation.composer_image_failed")
                : t(props.locale, "conversation.raw_text", { text: item.name })}
          </span>
          <button
            type="button"
            className="composer-image-remove"
            disabled={props.disabled}
            aria-label={t(props.locale, "conversation.composer_remove_image_aria", {
              name: item.name,
            })}
            onClick={() => {
              props.onRemove(item.localId);
            }}
          >
            <span className="remove-icon" aria-hidden="true" />
          </button>
        </div>
      ))}
    </div>
  );
}
