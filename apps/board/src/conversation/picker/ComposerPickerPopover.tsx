import { t, type Locale, type LocalizedText } from "@orca-board/i18n";
import {
  useLayoutEffect,
  useRef,
  type ReactElement,
} from "react";
import type { ComposerPickerStatus } from "./composer-picker-shared.ts";

export interface ComposerPickerPopoverProps<T> {
  readonly locale: Locale;
  readonly testId: string;
  readonly isOpen: boolean;
  readonly status: ComposerPickerStatus;
  readonly listboxId: string;
  readonly listboxAriaLabel: LocalizedText;
  readonly items: readonly T[];
  readonly optionIds: readonly string[];
  readonly activeIndex: number;
  readonly activeOptionId: string | null;
  readonly emptyLabel: LocalizedText;
  readonly noticeLabel?: LocalizedText | null | undefined;
  readonly errorLabel?: LocalizedText | null | undefined;
  readonly onRetry?: (() => void) | null | undefined;
  readonly header?: ReactElement | null | undefined;
  readonly renderOption: (
    item: T,
    optionId: string,
    active: boolean,
  ) => ReactElement;
}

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

function ComposerPickerBody<T>(
  props: Omit<
    ComposerPickerPopoverProps<T>,
    "testId" | "isOpen" | "listboxAriaLabel" | "activeOptionId" | "header"
  >,
): ReactElement {
  const { locale, status, listboxId, items, optionIds, activeIndex } = props;
  if (status === "loading" || status === "idle") {
    return (
      <div className="composer-picker-status" role="status">
        {t(locale, "conversation.composer_picker_loading")}
      </div>
    );
  }
  if (status === "notice" && props.noticeLabel !== undefined && props.noticeLabel !== null) {
    return (
      <div className="composer-picker-status" role="status">
        {props.noticeLabel}
      </div>
    );
  }
  if (status === "error" && props.errorLabel !== undefined && props.errorLabel !== null) {
    return (
      <div className="composer-picker-status composer-picker-status--error" role="alert">
        <span className="composer-picker-error-text">{props.errorLabel}</span>
        {props.onRetry !== undefined && props.onRetry !== null ? (
          <button
            type="button"
            className="composer-picker-action-button"
            onClick={props.onRetry}
          >
            {t(locale, "conversation.composer_picker_retry")}
          </button>
        ) : null}
      </div>
    );
  }
  if (items.length === 0) {
    return (
      <div className="composer-picker-status">
        {props.emptyLabel}
      </div>
    );
  }
  return (
    <>
      {items.map((item, index) => {
        const optionId = optionIds[index] ?? `${listboxId}-opt-${String(index)}`;
        return props.renderOption(item, optionId, index === activeIndex);
      })}
    </>
  );
}

/**
 * Shared floating picker popover anchored above the composer capsule.
 * Used by both `/` slash command picker and `@` repository file picker.
 */
export function ComposerPickerPopover<T>(
  props: ComposerPickerPopoverProps<T>,
): ReactElement | null {
  const { isOpen, items, activeOptionId } = props;
  const listboxRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const listbox = listboxRef.current;
    if (!isOpen || listbox === null) return;
    listbox.scrollTop = 0;
  }, [isOpen, items]);

  useLayoutEffect(() => {
    if (!isOpen || activeOptionId === null) return;
    const listbox = listboxRef.current;
    if (listbox === null) return;
    scrollActiveOptionIntoView(listbox, activeOptionId);
  }, [isOpen, activeOptionId]);

  if (!isOpen) return null;

  return (
    <div
      className="composer-picker-panel"
      data-testid={props.testId}
      onMouseDown={(event) => {
        event.preventDefault();
      }}
    >
      {props.header !== undefined && props.header !== null ? props.header : null}
      <div
        ref={listboxRef}
        id={props.listboxId}
        role="listbox"
        aria-label={props.listboxAriaLabel}
        className="composer-picker-list"
      >
        <ComposerPickerBody
          locale={props.locale}
          status={props.status}
          listboxId={props.listboxId}
          items={props.items}
          optionIds={props.optionIds}
          activeIndex={props.activeIndex}
          emptyLabel={props.emptyLabel}
          noticeLabel={props.noticeLabel}
          errorLabel={props.errorLabel}
          onRetry={props.onRetry}
          renderOption={props.renderOption}
        />
      </div>
    </div>
  );
}
