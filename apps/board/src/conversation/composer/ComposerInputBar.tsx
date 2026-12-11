import {
  ALLOWED_IMAGE_MIME_TYPES,
  type AgentSummary,
} from "@orca-board/contract";
import { t, type Locale } from "@orca-board/i18n";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent,
  type ReactElement,
} from "react";
import type { BoardApiClientBundle } from "../../shared/api-client.ts";
import { extractClipboardImageFiles } from "./image-attachments.ts";
import type { ComposerComboboxBinding } from "../picker/composer-picker-shared.ts";
import { FileMentionPicker } from "../picker/FileMentionPicker.tsx";
import { SlashCommandPicker } from "../picker/SlashCommandPicker.tsx";
import {
  useFileMentionPicker,
  type FileMentionPickerState,
} from "../picker/use-file-mention-picker.ts";
import {
  useSlashCommandPicker,
  type SlashCommandPickerState,
} from "../picker/use-slash-command-picker.ts";
import { useAutoGrowTextarea } from "./use-auto-grow-textarea.ts";
import type { ComposerController } from "./use-composer.ts";

export interface ComposerInputBarProps {
  readonly locale: Locale;
  readonly apiBundle: BoardApiClientBundle;
  readonly agent: AgentSummary | null;
  readonly agentName: string;
  readonly isLocked: boolean;
  readonly ctrl: ComposerController;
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

function ComposerAttachImageControl(props: {
  readonly locale: Locale;
  readonly disabled: boolean;
  readonly onAddFiles: (files: readonly File[]) => void;
}): ReactElement {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  return (
    <>
      <input
        ref={fileInputRef}
        type="file"
        className="sr-only-input"
        data-testid="composer-image-input"
        accept={ALLOWED_IMAGE_MIME_TYPES.join(",")}
        multiple
        disabled={props.disabled}
        onChange={(e) => {
          if (e.currentTarget.files !== null && e.currentTarget.files.length > 0) {
            props.onAddFiles(Array.from(e.currentTarget.files));
          }
          e.currentTarget.value = "";
        }}
      />
      <button
        type="button"
        className="composer-attach-button"
        data-testid="composer-add-image-button"
        disabled={props.disabled}
        aria-label={t(props.locale, "conversation.composer_add_image_aria")}
        title={t(props.locale, "conversation.composer_add_image")}
        onClick={() => { fileInputRef.current?.click(); }}
      >
        <AddImageIcon />
      </button>
    </>
  );
}

function handleTextareaPaste(
  event: ClipboardEvent<HTMLTextAreaElement>,
  addFiles: (files: readonly File[]) => void,
): void {
  const pasted = extractClipboardImageFiles(event.clipboardData);
  if (pasted.length > 0) {
    event.preventDefault();
    addFiles(pasted);
  }
}

function useTextareaCursorAndComposition(params: {
  readonly textareaRef: React.RefObject<HTMLTextAreaElement | null>;
  readonly text: string;
  readonly isDisabled: boolean;
  readonly isComposingRef: React.RefObject<boolean>;
  readonly pendingCursorRef: React.RefObject<number | null>;
}): void {
  const { textareaRef, text, isDisabled, isComposingRef, pendingCursorRef } = params;

  useEffect(() => {
    if (isDisabled) isComposingRef.current = false;
  }, [isDisabled, isComposingRef]);

  useLayoutEffect(() => {
    const pos = pendingCursorRef.current;
    if (pos === null) return;
    pendingCursorRef.current = null;
    const textarea = textareaRef.current;
    if (textarea === null) return;
    textarea.focus();
    textarea.setSelectionRange(pos, pos);
  }, [text, pendingCursorRef, textareaRef]);
}

function ComposerTextareaField(props: {
  readonly locale: Locale;
  readonly agentName: string;
  readonly isLocked: boolean;
  readonly ctrl: ComposerController;
  readonly combobox: ComposerComboboxBinding;
  readonly isComposingRef: React.RefObject<boolean>;
  readonly pendingCursorRef: React.RefObject<number | null>;
  readonly onSelectionChange: (start: number, end: number) => void;
}): ReactElement {
  const { locale, agentName, isLocked, ctrl, combobox, isComposingRef, onSelectionChange } = props;
  const { textareaRef, measureRef, widthProbeRef } = useAutoGrowTextarea(ctrl.text);
  const isDisabled = isLocked || ctrl.sending;
  const comboboxEnabled = combobox.isSupported && !isLocked;

  useTextareaCursorAndComposition({
    textareaRef, text: ctrl.text, isDisabled, isComposingRef, pendingCursorRef: props.pendingCursorRef,
  });

  const syncSelection = (el: HTMLTextAreaElement): void => {
    onSelectionChange(el.selectionStart, el.selectionEnd);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (event.nativeEvent.isComposing || isComposingRef.current) return;
    if (combobox.handleKeyDown(event)) return;
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      ctrl.send();
    }
  };

  return (
    <div className="composer-textarea-wrap">
      <div ref={widthProbeRef} className="composer-width-probe" aria-hidden="true" />
      <textarea ref={measureRef} className="composer-textarea composer-textarea--measure" rows={1} readOnly tabIndex={-1} aria-hidden="true" />
      <textarea
        ref={textareaRef}
        className="composer-textarea"
        data-testid="composer-textarea"
        rows={1}
        value={ctrl.text}
        disabled={isDisabled}
        placeholder={t(locale, "conversation.composer_placeholder", { name: agentName })}
        aria-label={t(locale, "conversation.composer_aria", { name: agentName })}
        role={comboboxEnabled ? "combobox" : undefined}
        aria-expanded={comboboxEnabled ? combobox.isOpen : undefined}
        aria-haspopup={comboboxEnabled ? "listbox" : undefined}
        aria-autocomplete={comboboxEnabled ? "list" : undefined}
        aria-controls={comboboxEnabled && combobox.isOpen ? combobox.listboxId : undefined}
        aria-activedescendant={comboboxEnabled && combobox.activeOptionId !== null ? combobox.activeOptionId : undefined}
        onCompositionStart={() => { isComposingRef.current = true; }}
        onCompositionEnd={(e) => { isComposingRef.current = false; syncSelection(e.currentTarget); }}
        onBlur={() => { isComposingRef.current = false; }}
        onChange={(e) => { syncSelection(e.currentTarget); ctrl.setText(e.currentTarget.value); }}
        onSelect={(e) => { syncSelection(e.currentTarget); }}
        onClick={(e) => { syncSelection(e.currentTarget); }}
        onKeyUp={(e) => { syncSelection(e.currentTarget); }}
        onKeyDown={onKeyDown}
        onPaste={(e) => { handleTextareaPaste(e, ctrl.addFiles); }}
      />
    </div>
  );
}

function resolveActiveCombobox(
  slashPicker: SlashCommandPickerState,
  filePicker: FileMentionPickerState,
): ComposerComboboxBinding {
  if (slashPicker.isOpen) return slashPicker;
  if (filePicker.isOpen) return filePicker;
  return {
    isSupported: slashPicker.isSupported || filePicker.isSupported,
    isOpen: false,
    listboxId: slashPicker.listboxId,
    activeOptionId: null,
    handleKeyDown: () => false,
  };
}

function useComposerPickers(
  props: ComposerInputBarProps,
  isComposingRef: React.RefObject<boolean>,
  pendingCursorRef: React.RefObject<number | null>,
): {
  readonly slashPicker: SlashCommandPickerState;
  readonly filePicker: FileMentionPickerState;
  readonly combobox: ComposerComboboxBinding;
  readonly handleSelectionChange: (start: number, end: number) => void;
} {
  const { apiBundle, agent, isLocked, ctrl } = props;
  const [selection, setSelection] = useState<{ readonly start: number; readonly end: number }>({
    start: 0, end: 0,
  });
  const { setText } = ctrl;

  const handleSelectionChange = useCallback((start: number, end: number): void => {
    setSelection((prev) => (prev.start === start && prev.end === end ? prev : { start, end }));
  }, []);
  const handleApplySelection = useCallback((nextText: string, nextCursor: number): void => {
    pendingCursorRef.current = nextCursor;
    setSelection({ start: nextCursor, end: nextCursor });
    setText(nextText);
  }, [pendingCursorRef, setText]);
  const handleSelectSlashText = useCallback((nextText: string): void => {
    handleApplySelection(nextText, nextText.length);
  }, [handleApplySelection]);

  const slashPicker = useSlashCommandPicker({
    apiBundle, agent, isLocked, sending: ctrl.sending, text: ctrl.text, isComposingRef,
    onSelectText: handleSelectSlashText,
    onUnauthorized: props.onUnauthorized, onVersionMismatch: props.onVersionMismatch,
  });
  const filePicker = useFileMentionPicker({
    apiBundle, agent, isLocked, sending: ctrl.sending, text: ctrl.text,
    selectionStart: selection.start, selectionEnd: selection.end, isComposingRef,
    onApplySelection: handleApplySelection,
    onUnauthorized: props.onUnauthorized, onVersionMismatch: props.onVersionMismatch,
  });

  return {
    slashPicker,
    filePicker,
    combobox: resolveActiveCombobox(slashPicker, filePicker),
    handleSelectionChange,
  };
}

export function ComposerInputBar(props: ComposerInputBarProps): ReactElement {
  const { locale, agentName, isLocked, ctrl } = props;
  const isComposingRef = useRef<boolean>(false);
  const pendingCursorRef = useRef<number | null>(null);
  const { slashPicker, filePicker, combobox, handleSelectionChange } = useComposerPickers(
    props, isComposingRef, pendingCursorRef,
  );

  return (
    <div className="composer-capsule-anchor">
      <SlashCommandPicker locale={locale} picker={slashPicker} />
      <FileMentionPicker locale={locale} picker={filePicker} />
      <div className={`composer-capsule${isLocked ? " composer-capsule--locked" : ""}`}>
        <ComposerAttachImageControl locale={locale} disabled={isLocked || ctrl.sending} onAddFiles={ctrl.addFiles} />
        <ComposerTextareaField
          locale={locale}
          agentName={agentName}
          isLocked={isLocked}
          ctrl={ctrl}
          combobox={combobox}
          isComposingRef={isComposingRef}
          pendingCursorRef={pendingCursorRef}
          onSelectionChange={handleSelectionChange}
        />
        <ComposerSendButton locale={locale} sending={ctrl.sending} canSubmit={ctrl.canSubmit} />
      </div>
    </div>
  );
}
