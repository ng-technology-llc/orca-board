import { MAX_AGENT_NAME_LENGTH, type AgentSummary } from "@orca-board/contract";
import { t, type Locale } from "@orca-board/i18n";
import { useEffect, useRef, useState, type ReactElement } from "react";
import {
  SidebarStatusDot,
  TreeGuides,
  resolveAgentDotKind,
  type TreeGuide,
} from "../../terminals/TerminalTreeParts.tsx";

export interface AgentRowRenameState {
  readonly editing: boolean;
  readonly draft: string;
  readonly saving: boolean;
  readonly start: () => void;
  readonly changeDraft: (value: string) => void;
  readonly submit: () => void;
  readonly cancel: () => void;
  readonly blur: () => void;
}

export function useAgentRowRename(params: {
  readonly agent: AgentSummary;
  readonly isSidebar: boolean;
  readonly restoreFocus: () => void;
  readonly onRenameAgent?: (agent: AgentSummary, name: string) => Promise<void>;
}): AgentRowRenameState {
  const { agent, isSidebar, restoreFocus, onRenameAgent } = params;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [saving, setSaving] = useState(false);
  const submittingRef = useRef(false);

  const finishEditing = (): void => {
    submittingRef.current = false;
    setSaving(false);
    setEditing(false);
    restoreFocus();
  };

  const start = (): void => {
    if (!isSidebar || onRenameAgent === undefined) return;
    setDraft(agent.customName ?? "");
    setEditing(true);
  };

  const cancel = (): void => {
    setEditing(false);
    restoreFocus();
  };

  const submit = (): void => {
    if (submittingRef.current || onRenameAgent === undefined) return;
    submittingRef.current = true;
    setSaving(true);
    onRenameAgent(agent, draft.trim().slice(0, MAX_AGENT_NAME_LENGTH)).then(
      finishEditing,
      finishEditing,
    );
  };

  const blur = (): void => {
    if (!submittingRef.current) setEditing(false);
  };

  return { editing, draft, saving, start, changeDraft: setDraft, submit, cancel, blur };
}

export function AgentRenameButton(props: {
  readonly locale: Locale;
  readonly agent: AgentSummary;
  readonly displayName: string;
  readonly onStartRename: () => void;
}): ReactElement {
  return (
    <button
      type="button"
      tabIndex={-1}
      className="agent-rename-button"
      data-testid={`agent-rename-${props.agent.id}`}
      aria-label={t(props.locale, "board.rename_agent_aria", { name: props.displayName })}
      title={t(props.locale, "board.rename_agent_title")}
      onClick={(e) => {
        e.stopPropagation();
        props.onStartRename();
      }}
    >
      <svg className="agent-rename-icon" viewBox="0 0 12 12" aria-hidden="true">
        <path
          d="M8.6 1.6a1.1 1.1 0 0 1 1.6 1.6L4.1 9.3l-2.3.6.6-2.3 6.2-6Z"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </button>
  );
}

export function AgentRenameEditor(props: {
  readonly locale: Locale;
  readonly agent: AgentSummary;
  readonly displayName: string;
  readonly guides: readonly TreeGuide[];
  readonly dotKind: ReturnType<typeof resolveAgentDotKind>;
  readonly draft: string;
  readonly saving: boolean;
  readonly onChangeDraft: (value: string) => void;
  readonly onSubmit: () => void;
  readonly onCancel: () => void;
  readonly onBlur: () => void;
}): ReactElement {
  const { locale, agent, displayName } = props;
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    const el = inputRef.current;
    if (el === null) return;
    el.focus();
    el.select();
  }, []);

  return (
    <div className="agent-row agent-row--editing">
      <span className="agent-cell agent-cell--name">
        <TreeGuides guides={props.guides} />
        <input
          ref={inputRef} type="text" className="agent-rename-input"
          data-testid={`agent-rename-input-${agent.id}`} maxLength={MAX_AGENT_NAME_LENGTH}
          value={props.draft} disabled={props.saving}
          placeholder={t(locale, "board.rename_input_placeholder")}
          aria-label={t(locale, "board.rename_input_aria", { name: displayName })}
          onClick={(e) => { e.stopPropagation(); }}
          onChange={(e) => { props.onChangeDraft(e.currentTarget.value); }}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") { e.preventDefault(); props.onSubmit(); }
            else if (e.key === "Escape") { e.preventDefault(); props.onCancel(); }
          }}
          onBlur={props.onBlur}
        />
      </span>
      <span className="agent-cell agent-cell--status">
        {props.dotKind === "unseen" ? (
          <span className="agent-cell--status-spacer" aria-hidden="true" />
        ) : (
          <SidebarStatusDot locale={locale} kind={props.dotKind} name={displayName} />
        )}
      </span>
    </div>
  );
}
