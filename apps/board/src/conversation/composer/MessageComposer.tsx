import {
  ALLOWED_IMAGE_MIME_TYPES,
  type AgentSummary,
  type SendAgentMessageOutput,
} from "@orca-board/contract";
import { t, type Locale } from "@orca-board/i18n";
import {
  useCallback,
  useLayoutEffect,
  useRef,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  type ReactElement,
} from "react";
import type { BoardApiClientBundle } from "../../shared/api-client.ts";
import { extractClipboardImageFiles } from "./image-attachments.ts";
import { formatAgentDisplayName, formatBoardApiError } from "../../agents/labels.ts";
import type { OwnerSendClient } from "./owner-send-client.ts";
import { useAutoGrowTextarea } from "./use-auto-grow-textarea.ts";
import {
  useComposerController,
  type ComposerController,
} from "./use-composer.ts";
import {
  ComposerImageStrip,
  ComposerLockBanner,
  getComposerLockInfo,
} from "./ComposerLockBanner.tsx";
import { SlashCommandPicker } from "./SlashCommandPicker.tsx";
import {
  useSlashCommandPicker,
  type SlashCommandPickerState,
} from "./use-slash-command-picker.ts";

export interface MessageComposerProps {
  readonly locale: Locale;
  readonly apiBundle: BoardApiClientBundle;
  readonly ownerSendClient: OwnerSendClient;
  readonly agent: AgentSummary | null;
  readonly viewingPreviousSession: boolean;
  readonly onBackToCurrentSession: () => void;
  readonly onOpenTerminalFallback: () => void;
  readonly onMessageSent: (
    output: SendAgentMessageOutput,
    sentText: string,
  ) => void;
  readonly onUnauthorized: () => void;
  readonly onVersionMismatch: () => void;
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

function SendingSpinnerIcon(): ReactElement {
  return (
    <svg className="composer-send-spinner" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth={1.85} strokeLinecap="round" aria-hidden="true">
      <path d="M8 2.5A5.5 5.5 0 1 1 2.5 8" />
    </svg>
  );
}

function ComposerSendButton(props: {
  readonly locale: Locale;
  readonly sending: boolean;
  readonly canSubmit: boolean;
}): ReactElement {
  const label = props.sending
    ? t(props.locale, "conversation.composer_sending")
    : t(props.locale, "conversation.composer_send");
  return (
    <button
      type="submit"
      className={`composer-send-button${props.sending ? " composer-send-button--sending" : ""}`}
      data-testid="composer-send-button"
      aria-label={label}
      title={label}
      disabled={!props.canSubmit}
    >
      {props.sending ? <SendingSpinnerIcon /> : <SendArrowIcon />}
    </button>
  );
}

function ComposerTextareaField(props: {
  readonly locale: Locale;
  readonly agentName: string;
  readonly isLocked: boolean;
  readonly ctrl: ComposerController;
  readonly picker: SlashCommandPickerState;
  readonly isComposingRef: React.RefObject<boolean>;
  readonly pendingCursorRef: React.RefObject<number | null>;
}): ReactElement {
  const { locale, agentName, isLocked, ctrl, picker, isComposingRef, pendingCursorRef } = props;
  const { textareaRef, measureRef, widthProbeRef } = useAutoGrowTextarea(ctrl.text);
  const comboboxEnabled = picker.isSupported && !isLocked;

  useLayoutEffect(() => {
    const pos = pendingCursorRef.current;
    if (pos === null) return;
    pendingCursorRef.current = null;
    const textarea = textareaRef.current;
    if (textarea === null) return;
    textarea.focus();
    textarea.setSelectionRange(pos, pos);
  }, [ctrl.text, pendingCursorRef, textareaRef]);

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.nativeEvent.isComposing || isComposingRef.current) return;
    if (picker.handleKeyDown(event)) return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      ctrl.send();
    }
  };
  const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>): void => {
    const pasted = extractClipboardImageFiles(event.clipboardData);
    if (pasted.length > 0) { event.preventDefault(); ctrl.addFiles(pasted); }
  };

  return (
    <div className="composer-textarea-wrap">
      <div ref={widthProbeRef} className="composer-width-probe" aria-hidden="true" />
      <textarea ref={measureRef} className="composer-textarea composer-textarea--measure" rows={1} readOnly tabIndex={-1} aria-hidden="true" />
      <textarea
        ref={textareaRef}
        className="composer-textarea" data-testid="composer-textarea" rows={1}
        value={ctrl.text} disabled={isLocked || ctrl.sending}
        placeholder={t(locale, "conversation.composer_placeholder", { name: agentName })}
        aria-label={t(locale, "conversation.composer_aria", { name: agentName })}
        role={comboboxEnabled ? "combobox" : undefined}
        aria-expanded={comboboxEnabled ? picker.isOpen : undefined}
        aria-haspopup={comboboxEnabled ? "listbox" : undefined}
        aria-autocomplete={comboboxEnabled ? "list" : undefined}
        aria-controls={comboboxEnabled && picker.isOpen ? picker.listboxId : undefined}
        aria-activedescendant={comboboxEnabled && picker.activeOptionId !== null ? picker.activeOptionId : undefined}
        onCompositionStart={() => { isComposingRef.current = true; }}
        onCompositionEnd={() => { isComposingRef.current = false; }}
        onChange={(e) => { ctrl.setText(e.currentTarget.value); }}
        onKeyDown={onKeyDown} onPaste={onPaste}
      />
    </div>
  );
}

function ComposerInputBar(props: {
  readonly locale: Locale;
  readonly agentName: string;
  readonly isLocked: boolean;
  readonly ctrl: ComposerController;
  readonly picker: SlashCommandPickerState;
  readonly isComposingRef: React.RefObject<boolean>;
  readonly pendingCursorRef: React.RefObject<number | null>;
}): ReactElement {
  const { locale, isLocked, ctrl, picker } = props;
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  return (
    <div className="composer-capsule-anchor">
      <SlashCommandPicker locale={locale} picker={picker} />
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
        <ComposerTextareaField {...props} />
        <ComposerSendButton locale={locale} sending={ctrl.sending} canSubmit={ctrl.canSubmit} />
      </div>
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
                type="button" className="composer-error-retry" data-testid="composer-retry-upload-button"
                disabled={props.lockInfo !== null || props.ctrl.sending} onClick={props.ctrl.retryFailedImages}
              >
                {t(props.locale, "conversation.composer_retry_upload")}
              </button>
            ) : (
              <button
                type="button" className="composer-error-retry" data-testid="composer-retry-button"
                disabled={!props.ctrl.canSubmit} onClick={props.ctrl.send}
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

function handleComposerDrop(
  event: DragEvent<HTMLFormElement>,
  ctrl: { readonly addFiles: (files: readonly File[]) => void },
): void {
  const dropped = extractClipboardImageFiles(event.dataTransfer);
  if (dropped.length > 0) {
    event.preventDefault();
    ctrl.addFiles(dropped);
  }
}

export function MessageComposer(props: MessageComposerProps): ReactElement {
  const { locale, agent, apiBundle, onUnauthorized, onVersionMismatch } = props;
  const lockInfo = getComposerLockInfo(locale, agent, props.viewingPreviousSession);
  const isLocked = lockInfo !== null;
  const isComposingRef = useRef<boolean>(false);
  const pendingCursorRef = useRef<number | null>(null);
  const ctrl = useComposerController({
    apiBundle, ownerSendClient: props.ownerSendClient, agent, isLocked,
    onMessageSent: props.onMessageSent, onUnauthorized, onVersionMismatch,
  });
  const { setText } = ctrl;
  const handleSelectSlashText = useCallback((nextText: string): void => {
    pendingCursorRef.current = nextText.length;
    setText(nextText);
  }, [setText]);
  const picker = useSlashCommandPicker({
    apiBundle, agent, isLocked, sending: ctrl.sending, text: ctrl.text,
    isComposingRef, onSelectText: handleSelectSlashText, onUnauthorized, onVersionMismatch,
  });

  return (
    <form
      className={`message-composer${isLocked ? " message-composer--locked" : ""}`}
      data-testid="message-composer"
      onDragOver={(e) => { if (!isLocked) e.preventDefault(); }}
      onDrop={(e) => { handleComposerDrop(e, ctrl); }}
      onSubmit={(e) => { e.preventDefault(); ctrl.send(); }}
    >
      <div className="composer-inner">
        {lockInfo !== null ? (
          <ComposerLockBanner
            locale={locale} lockInfo={lockInfo}
            onBackToCurrentSession={props.onBackToCurrentSession}
            onOpenTerminalFallback={props.onOpenTerminalFallback}
          />
        ) : null}
        <ComposerImageStrip
          locale={locale} images={ctrl.images} disabled={ctrl.sending}
          canRetry={!isLocked && !ctrl.sending}
          onRetry={ctrl.retryImage} onRemove={ctrl.removeImage}
        />
        <ComposerInputBar
          locale={locale} agentName={agent !== null ? formatAgentDisplayName(locale, agent) : ""}
          isLocked={isLocked} ctrl={ctrl} picker={picker}
          isComposingRef={isComposingRef} pendingCursorRef={pendingCursorRef}
        />
        <ComposerBelowNotices locale={locale} agent={agent} lockInfo={lockInfo} ctrl={ctrl} />
      </div>
    </form>
  );
}
