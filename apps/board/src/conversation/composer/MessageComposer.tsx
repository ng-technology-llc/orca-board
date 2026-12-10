import {
  ALLOWED_IMAGE_MIME_TYPES,
  type AgentSummary,
  type SendAgentMessageOutput,
} from "@orca-board/contract";
import { t, type Locale } from "@orca-board/i18n";
import {
  useLayoutEffect,
  useRef,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type ReactElement,
} from "react";
import type { BoardApiClientBundle } from "../../shared/api-client.ts";
import { extractClipboardImageFiles } from "./image-attachments.ts";
import { formatBoardApiError } from "../../agents/labels.ts";
import type { OwnerSendClient } from "./owner-send-client.ts";
import {
  useComposerController,
  type ComposerController,
} from "./use-composer.ts";
import {
  ComposerImageStrip,
  ComposerLockBanner,
  getComposerLockInfo,
} from "./ComposerLockBanner.tsx";

export interface MessageComposerProps {
  readonly locale: Locale;
  readonly apiBundle: BoardApiClientBundle;
  readonly ownerSendClient: OwnerSendClient;
  readonly agent: AgentSummary | null;
  readonly viewingPreviousSession: boolean;
  readonly onBackToCurrentSession: () => void;
  readonly onOpenTerminalFallback: () => void;
  readonly onOpenQuestions?: () => void;
  readonly onMessageSent: (
    output: SendAgentMessageOutput,
    sentText: string,
  ) => void;
  readonly onUnauthorized: () => void;
  readonly onVersionMismatch: () => void;
}

const MAX_TEXTAREA_HEIGHT_PX = 180;

function syncTextareaHeight(el: HTMLTextAreaElement): void {
  el.style.height = "auto";
  if (el.scrollHeight <= 0) return;
  const nextHeight = Math.min(el.scrollHeight, MAX_TEXTAREA_HEIGHT_PX);
  el.style.height = `${String(nextHeight)}px`;
  el.style.overflowY = el.scrollHeight > MAX_TEXTAREA_HEIGHT_PX ? "auto" : "hidden";
}

function useAutoGrowTextarea(text: string): React.RefObject<HTMLTextAreaElement | null> {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (el !== null) syncTextareaHeight(el);
  }, [text]);

  useLayoutEffect(() => {
    const el = textareaRef.current;
    if (el === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      syncTextareaHeight(el);
    });
    observer.observe(el);
    return () => { observer.disconnect(); };
  }, []);

  return textareaRef;
}

function AddImageIcon(): ReactElement {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinecap="round" aria-hidden="true">
      <path d="M8 3.5V12.5M3.5 8H12.5" />
    </svg>
  );
}

function SendArrowIcon(): ReactElement {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.85} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 12.5V3.5M4 7.25L8 3.25L12 7.25" />
    </svg>
  );
}

function ComposerInputBar(props: {
  readonly locale: Locale;
  readonly agentName: string;
  readonly isLocked: boolean;
  readonly ctrl: ComposerController;
}): ReactElement {
  const { locale, agentName, isLocked, ctrl } = props;
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useAutoGrowTextarea(ctrl.text);
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      ctrl.send();
    }
  };
  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>): void => {
    const pasted = extractClipboardImageFiles(event.clipboardData);
    if (pasted.length > 0) { event.preventDefault(); ctrl.addFiles(pasted); }
  };

  return (
    <div className={`composer-capsule${isLocked ? " composer-capsule--locked" : ""}`}>
      <input
        ref={fileInputRef} type="file" className="sr-only-input"
        data-testid="composer-image-input" accept={ALLOWED_IMAGE_MIME_TYPES.join(",")}
        multiple disabled={isLocked || ctrl.sending}
        onChange={(e) => {
          if (e.currentTarget.files !== null && e.currentTarget.files.length > 0) {
            ctrl.addFiles(Array.from(e.currentTarget.files));
          }
          e.currentTarget.value = "";
        }}
      />
      <button
        type="button" className="composer-attach-button"
        data-testid="composer-add-image-button" disabled={isLocked || ctrl.sending}
        aria-label={t(locale, "conversation.composer_add_image_aria")}
        title={t(locale, "conversation.composer_add_image")}
        onClick={() => { fileInputRef.current?.click(); }}
      >
        <AddImageIcon />
      </button>
      <textarea
        ref={textareaRef}
        className="composer-textarea" data-testid="composer-textarea" rows={1}
        value={ctrl.text} disabled={isLocked || ctrl.sending}
        placeholder={t(locale, "conversation.composer_placeholder", { name: agentName })}
        aria-label={t(locale, "conversation.composer_aria", { name: agentName })}
        onChange={(e) => { ctrl.setText(e.currentTarget.value); }}
        onKeyDown={onKeyDown} onPaste={onPaste}
      />
      <button
        type="submit" className="composer-send-button" data-testid="composer-send-button"
        aria-label={ctrl.sending ? t(locale, "conversation.composer_sending") : t(locale, "conversation.composer_send")}
        disabled={!ctrl.canSubmit}
      >
        <SendArrowIcon />
      </button>
    </div>
  );
}

function ComposerBelowNotices(props: {
  readonly locale: Locale;
  readonly agent: AgentSummary | null;
  readonly lockInfo: ReturnType<typeof getComposerLockInfo>;
  readonly ctrl: ComposerController;
}): ReactElement {
  return (
    <>
      {props.ctrl.errorCode !== null ? (
        <div className="composer-error-row" data-testid="composer-error" role="alert">
          <span className="composer-error-icon" aria-hidden="true" />
          <span>{formatBoardApiError(props.locale, props.ctrl.errorCode)}</span>
          {props.ctrl.errorCode === "TERMINAL_NOT_READY" ? (
            props.ctrl.hasFailedImage ? (
              <button
                type="button"
                className="composer-error-retry"
                data-testid="composer-retry-upload-button"
                disabled={props.lockInfo !== null || props.ctrl.sending}
                onClick={props.ctrl.retryFailedImages}
              >
                {t(props.locale, "conversation.composer_retry_upload")}
              </button>
            ) : (
              <button
                type="button"
                className="composer-error-retry"
                data-testid="composer-retry-button"
                disabled={!props.ctrl.canSubmit}
                onClick={props.ctrl.send}
              >
                {t(props.locale, "conversation.composer_retry_send")}
              </button>
            )
          ) : null}
        </div>
      ) : null}
      {props.lockInfo === null && props.agent !== null && props.agent.status === "working" ? (
        <p className="composer-working-hint" data-testid="composer-working-hint">
          {t(props.locale, "conversation.composer_working_hint")}
        </p>
      ) : null}
    </>
  );
}

export function MessageComposer(props: MessageComposerProps): ReactElement {
  const { locale, agent } = props;
  const lockInfo = getComposerLockInfo(locale, agent, props.viewingPreviousSession);
  const isLocked = lockInfo !== null;
  const ctrl = useComposerController({
    apiBundle: props.apiBundle,
    ownerSendClient: props.ownerSendClient,
    agent,
    isLocked,
    onMessageSent: props.onMessageSent,
    onUnauthorized: props.onUnauthorized,
    onVersionMismatch: props.onVersionMismatch,
  });

  const handleDrop = (event: DragEvent<HTMLFormElement>): void => {
    const dropped = extractClipboardImageFiles(event.dataTransfer);
    if (dropped.length > 0) {
      event.preventDefault();
      ctrl.addFiles(dropped);
    }
  };

  return (
    <form
      className={`message-composer${isLocked ? " message-composer--locked" : ""}`}
      data-testid="message-composer"
      onDragOver={(e) => {
        if (!isLocked) e.preventDefault();
      }}
      onDrop={handleDrop}
      onSubmit={(e) => {
        e.preventDefault();
        ctrl.send();
      }}
    >
      <div className="composer-inner">
        {lockInfo !== null ? (
          <ComposerLockBanner
            locale={locale}
            lockInfo={lockInfo}
            onBackToCurrentSession={props.onBackToCurrentSession}
            onOpenTerminalFallback={props.onOpenTerminalFallback}
            {...(props.onOpenQuestions !== undefined
              ? { onOpenQuestions: props.onOpenQuestions }
              : {})}
          />
        ) : null}
        <ComposerImageStrip
          locale={locale}
          images={ctrl.images}
          disabled={ctrl.sending}
          canRetry={!isLocked && !ctrl.sending}
          onRetry={ctrl.retryImage}
          onRemove={ctrl.removeImage}
        />
        <ComposerInputBar locale={locale} agentName={agent?.name ?? ""} isLocked={isLocked} ctrl={ctrl} />
        <ComposerBelowNotices locale={locale} agent={agent} lockInfo={lockInfo} ctrl={ctrl} />
      </div>
    </form>
  );
}
