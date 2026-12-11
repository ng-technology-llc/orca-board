import {
  useState,
  type Dispatch,
  type KeyboardEvent,
  type SetStateAction,
} from "react";

const NON_ID_CHAR_RE = /[^A-Za-z0-9_-]/gu;

export type ComposerPickerStatus =
  | "idle"
  | "loading"
  | "ready"
  | "notice"
  | "error";

export interface ComposerComboboxBinding {
  readonly isSupported: boolean;
  readonly isOpen: boolean;
  readonly listboxId: string;
  readonly activeOptionId: string | null;
  readonly handleKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean;
}

function encodePickerIdPart(raw: string): string {
  return raw.replace(
    NON_ID_CHAR_RE,
    (ch) => `_x${(ch.codePointAt(0) ?? 0).toString(16)}_`,
  );
}

/**
 * Generates stable, unique, valid HTML option IDs for a composer picker listbox.
 */
export function buildPickerOptionIds(
  listboxId: string,
  prefix: string,
  keys: readonly string[],
): readonly string[] {
  const counts = new Map<string, number>();
  return keys.map((key) => {
    const encoded = encodePickerIdPart(key);
    const seen = counts.get(encoded) ?? 0;
    counts.set(encoded, seen + 1);
    return seen === 0
      ? `${listboxId}-${prefix}-${encoded}`
      : `${listboxId}-${prefix}-${encoded}-${String(seen)}`;
  });
}

export interface PickerKeyNavigationParams<T> {
  readonly event: KeyboardEvent<HTMLTextAreaElement>;
  readonly isOpen: boolean;
  readonly activeIndex: number;
  readonly items: readonly T[];
  readonly onDismiss: () => void;
  readonly onMoveHighlight: (updater: (prev: number) => number) => void;
  readonly onSelect: (item: T) => void;
}

/**
 * Shared keyboard navigation for composer picker popovers:
 * Escape dismisses, ArrowUp/ArrowDown move active highlight, Enter/Tab pick.
 */
export function handlePickerKeyNavigation<T>(
  params: PickerKeyNavigationParams<T>,
): boolean {
  const { event, isOpen, activeIndex, items } = params;
  if (!isOpen) return false;
  if (event.key === "Escape") {
    event.preventDefault();
    params.onDismiss();
    return true;
  }
  if (activeIndex < 0) return false;
  if (event.key === "ArrowDown") {
    event.preventDefault();
    params.onMoveHighlight((prev) => Math.min(prev + 1, items.length - 1));
    return true;
  }
  if (event.key === "ArrowUp") {
    event.preventDefault();
    params.onMoveHighlight((prev) => Math.max(prev - 1, 0));
    return true;
  }
  if ((event.key === "Enter" || event.key === "Tab") && !event.shiftKey) {
    const selected = items[activeIndex];
    if (selected !== undefined) {
      event.preventDefault();
      params.onSelect(selected);
      return true;
    }
  }
  return false;
}

/**
 * Tracks active option index for a composer picker and resets it to 0 when filterKey changes.
 */
export function usePickerHighlight(
  filterKey: string,
  itemCount: number,
  isOpen: boolean,
  isReady: boolean,
): {
  readonly activeIndex: number;
  readonly setHighlightedIndex: Dispatch<SetStateAction<number>>;
} {
  const [lastFilterKey, setLastFilterKey] = useState<string>(filterKey);
  const [highlightedIndex, setHighlightedIndex] = useState<number>(0);
  if (filterKey !== lastFilterKey) {
    setLastFilterKey(filterKey);
    setHighlightedIndex(0);
  }
  const activeIndex =
    isOpen && isReady && itemCount > 0
      ? Math.min(highlightedIndex, itemCount - 1)
      : -1;
  return { activeIndex, setHighlightedIndex };
}
