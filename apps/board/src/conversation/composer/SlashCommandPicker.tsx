import type { SlashCommand } from "@orca-board/contract";
import { t, type Locale, type LocalizedText } from "@orca-board/i18n";
import { memo, useLayoutEffect, useRef, type ReactElement } from "react";
import { formatBoardApiError } from "../../agents/labels.ts";
import type {
  SlashCommandPickerState,
  SlashCommandsError,
} from "./use-slash-command-picker.ts";

export interface SlashCommandPickerProps {
  readonly locale: Locale;
  readonly picker: SlashCommandPickerState;
}

function formatSlashCommandsError(
  locale: Locale,
  error: SlashCommandsError,
): LocalizedText {
  if (error.kind === "unavailable") {
    return t(locale, "errors.message.slash_commands_unavailable", {
      reason: error.reason,
    });
  }
  return formatBoardApiError(locale, error.code);
}

interface SlashCommandOptionProps {
  readonly id: string;
  readonly locale: Locale;
  readonly command: SlashCommand;
  readonly active: boolean;
  readonly onSelect: (command: SlashCommand) => void;
}

const SlashCommandOption = memo(function SlashCommandOptionItem(
  props: SlashCommandOptionProps,
): ReactElement {
  const { id, locale, command, active, onSelect } = props;
  return (
    <div
      id={id}
      role="option"
      aria-selected={active}
      className={`slash-picker-option${active ? " slash-picker-option--active" : ""}`}
      onClick={() => {
        onSelect(command);
      }}
    >
      <div className="slash-picker-option-head">
        <span className="slash-picker-option-name">
          {t(locale, "conversation.slash_command_name", { name: command.name })}
        </span>
        {command.argumentHint !== null && command.argumentHint.length > 0 ? (
          <span className="slash-picker-option-args">
            {t(locale, "conversation.raw_text", { text: command.argumentHint })}
          </span>
        ) : null}
        {command.builtin ? (
          <span className="slash-picker-builtin-badge">
            {t(locale, "conversation.slash_picker_builtin_badge")}
          </span>
        ) : null}
      </div>
      {command.description.length > 0 ? (
        <span className="slash-picker-option-desc">
          {t(locale, "conversation.raw_text", { text: command.description })}
        </span>
      ) : null}
    </div>
  );
});

function scrollActiveOptionIntoView(
  listbox: HTMLDivElement,
  activeOptionId: string,
): void {
  const activeEl = document.getElementById(activeOptionId);
  if (activeEl === null || !listbox.contains(activeEl)) return;
  const listRect = listbox.getBoundingClientRect();
  const itemRect = activeEl.getBoundingClientRect();
  if (itemRect.top < listRect.top) {
    listbox.scrollTop -= listRect.top - itemRect.top;
  } else if (itemRect.bottom > listRect.bottom) {
    listbox.scrollTop += itemRect.bottom - listRect.bottom;
  }
}

function SlashPickerBody(props: {
  readonly locale: Locale;
  readonly picker: SlashCommandPickerState;
}): ReactElement | null {
  const { locale, picker } = props;
  if (picker.status === "loading" || picker.status === "idle") {
    return (
      <div className="slash-picker-status" role="status">
        {t(locale, "conversation.slash_picker_loading")}
      </div>
    );
  }
  if (picker.status === "error" && picker.error !== null) {
    return (
      <div className="slash-picker-status slash-picker-status--error" role="alert">
        <span className="slash-picker-error-text">
          {formatSlashCommandsError(locale, picker.error)}
        </span>
        <button
          type="button"
          className="slash-picker-action-button"
          onClick={picker.retry}
        >
          {t(locale, "conversation.slash_picker_retry")}
        </button>
      </div>
    );
  }
  if (picker.commands.length === 0) {
    return (
      <div className="slash-picker-status">
        {t(locale, "conversation.slash_picker_empty")}
      </div>
    );
  }
  return (
    <>
      {picker.commands.map((command, index) => {
        const optionId = picker.optionIds[index] ?? `${picker.listboxId}-cmd-${String(index)}`;
        return (
          <SlashCommandOption
            key={optionId}
            id={optionId}
            locale={locale}
            command={command}
            active={index === picker.activeIndex}
            onSelect={picker.selectCommand}
          />
        );
      })}
    </>
  );
}

export function SlashCommandPicker(
  props: SlashCommandPickerProps,
): ReactElement | null {
  const { locale, picker } = props;
  const listboxRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const listbox = listboxRef.current;
    if (!picker.isOpen || listbox === null) return;
    listbox.scrollTop = 0;
  }, [picker.isOpen, picker.commands]);

  useLayoutEffect(() => {
    if (!picker.isOpen || picker.activeOptionId === null) return;
    const listbox = listboxRef.current;
    if (listbox === null) return;
    scrollActiveOptionIntoView(listbox, picker.activeOptionId);
  }, [picker.isOpen, picker.activeOptionId]);

  if (!picker.isOpen) return null;

  return (
    <div
      className="slash-picker-panel"
      data-testid="slash-command-picker"
      onMouseDown={(event) => {
        event.preventDefault();
      }}
    >
      {picker.status === "ready" ? (
        <div className="slash-picker-header">
          <button
            type="button"
            className="slash-picker-action-button"
            disabled={picker.refreshing}
            onClick={picker.refresh}
          >
            {t(locale, "conversation.slash_picker_refresh")}
          </button>
        </div>
      ) : null}
      <div
        ref={listboxRef}
        id={picker.listboxId}
        role="listbox"
        aria-label={t(locale, "conversation.slash_picker_listbox_aria")}
        className="slash-picker-list"
      >
        <SlashPickerBody locale={locale} picker={picker} />
      </div>
    </div>
  );
}
