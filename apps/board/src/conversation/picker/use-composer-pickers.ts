import type { AgentId, AgentSummary } from "@orca-board/contract";
import { useCallback, useState } from "react";
import type { BoardApiClientBundle } from "../../shared/api-client.ts";
import type { ComposerComboboxBinding } from "./composer-picker-shared.ts";
import {
  useFileMentionPicker,
  type FileMentionPickerState,
} from "./use-file-mention-picker.ts";
import {
  useSlashCommandPicker,
  type SlashCommandPickerState,
} from "./use-slash-command-picker.ts";

export interface UseComposerPickersParams {
  readonly apiBundle: BoardApiClientBundle;
  readonly agent: AgentSummary | null;
  readonly isLocked: boolean;
  readonly sending: boolean;
  readonly text: string;
  readonly setText: (nextText: string) => void;
  readonly isComposingRef: React.RefObject<boolean>;
  readonly pendingCursorRef: React.RefObject<number | null>;
  readonly onUnauthorized: () => void;
  readonly onVersionMismatch: () => void;
}

export interface ComposerPickersResult {
  readonly slashPicker: SlashCommandPickerState;
  readonly filePicker: FileMentionPickerState;
  readonly combobox: ComposerComboboxBinding;
  readonly handleTextChange: (nextText: string, selectionStart: number, selectionEnd: number) => void;
  readonly handleSelectionChange: (selectionStart: number, selectionEnd: number) => void;
}

interface TrackedSelection {
  readonly agentId: AgentId | null;
  readonly text: string;
  readonly start: number;
  readonly end: number;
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

function useTrackedComposerSelection(
  agentId: AgentId | null,
  text: string,
  setText: (nextText: string) => void,
  pendingCursorRef: React.RefObject<number | null>,
) {
  const [tracked, setTracked] = useState<TrackedSelection>({
    agentId,
    text,
    start: 0,
    end: 0,
  });

  if (tracked.agentId !== agentId || tracked.text !== text) {
    setTracked({ agentId, text, start: 0, end: 0 });
  }
  const matches = tracked.agentId === agentId && tracked.text === text;

  const handleSelectionChange = useCallback(
    (start: number, end: number): void => {
      setTracked((prev) =>
        prev.agentId === agentId && prev.text === text && prev.start === start && prev.end === end
          ? prev
          : { agentId, text, start, end },
      );
    },
    [agentId, text],
  );

  const handleTextChange = useCallback(
    (nextText: string, start: number, end: number): void => {
      setTracked({ agentId, text: nextText, start, end });
      setText(nextText);
    },
    [agentId, setText],
  );

  const handleApplySelection = useCallback(
    (nextText: string, nextCursor: number): void => {
      pendingCursorRef.current = nextCursor;
      setTracked({ agentId, text: nextText, start: nextCursor, end: nextCursor });
      setText(nextText);
    },
    [agentId, pendingCursorRef, setText],
  );

  return {
    selectionStart: matches ? tracked.start : 0,
    selectionEnd: matches ? tracked.end : 0,
    handleSelectionChange,
    handleTextChange,
    handleApplySelection,
  };
}

/**
 * Coordinates the `/` slash command picker and `@` file mention picker for the composer.
 * Resets tracked caret position whenever the active agent changes or composer text is
 * updated programmatically (such as clearing on send or restoring a draft), preventing
 * unintended `@` popups on externally replaced text.
 */
export function useComposerPickers(
  params: UseComposerPickersParams,
): ComposerPickersResult {
  const { apiBundle, agent, isLocked, sending, text, setText, isComposingRef, pendingCursorRef } = params;
  const agentId: AgentId | null = agent !== null ? agent.id : null;
  const {
    selectionStart,
    selectionEnd,
    handleSelectionChange,
    handleTextChange,
    handleApplySelection,
  } = useTrackedComposerSelection(agentId, text, setText, pendingCursorRef);

  const handleSelectSlashText = useCallback(
    (nextText: string): void => {
      handleApplySelection(nextText, nextText.length);
    },
    [handleApplySelection],
  );

  const slashPicker = useSlashCommandPicker({
    apiBundle,
    agent,
    isLocked,
    sending,
    text,
    isComposingRef,
    onSelectText: handleSelectSlashText,
    onUnauthorized: params.onUnauthorized,
    onVersionMismatch: params.onVersionMismatch,
  });

  const filePicker = useFileMentionPicker({
    apiBundle,
    agent,
    isLocked,
    sending,
    text,
    selectionStart,
    selectionEnd,
    isComposingRef,
    onApplySelection: handleApplySelection,
    onUnauthorized: params.onUnauthorized,
    onVersionMismatch: params.onVersionMismatch,
  });

  return {
    slashPicker,
    filePicker,
    combobox: resolveActiveCombobox(slashPicker, filePicker),
    handleTextChange,
    handleSelectionChange,
  };
}
