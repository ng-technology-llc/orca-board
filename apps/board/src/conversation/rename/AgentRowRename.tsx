import { MAX_AGENT_NAME_LENGTH, type AgentSummary } from "@orca-board/contract";
import { t, type Locale, type LocalizedText } from "@orca-board/i18n";
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
} from "react";
import {
  SidebarStatusDot,
  TreeGuides,
  focusEnclosingTreeItem,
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
  /** F2 on the row itself starts renaming; every other key goes on to the tree. */
  readonly handleRowKeyDown: (
    event: KeyboardEvent<HTMLLIElement>,
    onKeyDownRow: ((event: KeyboardEvent<HTMLLIElement>) => void) | undefined,
  ) => void;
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
    if (submittingRef.current) return;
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

  const handleRowKeyDown: AgentRowRenameState["handleRowKeyDown"] = (event, onKeyDownRow) => {
    const startsRename = isSidebar && !editing && onRenameAgent !== undefined;
    if (startsRename && event.key === "F2" && event.target === event.currentTarget) {
      event.preventDefault();
      start();
      return;
    }
    onKeyDownRow?.(event);
  };

  return {
    editing, draft, saving, start, changeDraft: setDraft, submit, cancel, blur, handleRowKeyDown,
  };
}

function AgentRenameButton(props: {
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

function AgentRenameEditor(props: {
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
          value={props.draft} readOnly={props.saving}
          placeholder={t(locale, "board.rename_input_placeholder")}
          aria-label={t(locale, "board.rename_input_aria", { name: displayName })}
          onClick={(e) => { e.stopPropagation(); }}
          onChange={(e) => { props.onChangeDraft(e.currentTarget.value); }}
          onKeyDown={(e) => {
            e.stopPropagation();
            // Enter and Escape during composition accept or drop the candidate, not the name.
            if (e.nativeEvent.isComposing) return;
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

/** The inside of a conversation row: its cells as a button, or the name editor in their place. */
export function RenamableAgentRowBody(props: {
  readonly locale: Locale;
  readonly agent: AgentSummary;
  readonly displayName: string;
  readonly isSidebar: boolean;
  readonly guides: readonly TreeGuide[];
  readonly rowTitle: LocalizedText | undefined;
  readonly openAriaLabel: LocalizedText;
  readonly dotKind: ReturnType<typeof resolveAgentDotKind>;
  readonly canRename: boolean;
  readonly rename: AgentRowRenameState;
  readonly onFocusRow: (() => void) | undefined;
  readonly onSelectAgent: (agent: AgentSummary) => void;
  readonly onMarkReadAgent: (agent: AgentSummary) => void;
  readonly cells: ReactElement;
}): ReactElement {
  const { locale, agent, displayName, isSidebar, dotKind, rename } = props;
  const showWaitingStripe = !isSidebar && agent.status === "waiting";
  const focusAndRun = (element: HTMLElement, action: () => void): void => {
    props.onFocusRow?.();
    focusEnclosingTreeItem(element);
    action();
  };
  return (
    <div className="agent-row-container" title={isSidebar ? props.rowTitle : undefined}>
      {showWaitingStripe ? (
        <span className="agent-waiting-mark agent-waiting-mark--stripe" data-testid={`agent-waiting-mark-${agent.id}`} aria-hidden="true" />
      ) : null}
      {isSidebar && !rename.editing && props.canRename ? (
        <AgentRenameButton locale={locale} agent={agent} displayName={displayName} onStartRename={rename.start} />
      ) : null}
      {isSidebar && rename.editing ? (
        <AgentRenameEditor
          locale={locale} agent={agent} displayName={displayName} guides={props.guides} dotKind={dotKind}
          draft={rename.draft} saving={rename.saving}
          onChangeDraft={rename.changeDraft} onSubmit={rename.submit} onCancel={rename.cancel} onBlur={rename.blur}
        />
      ) : (
        <button
          type="button" tabIndex={-1} className="agent-row agent-row--actionable"
          data-testid={`agent-open-${agent.id}`} title={props.rowTitle}
          aria-label={props.openAriaLabel}
          onClick={(e) => { focusAndRun(e.currentTarget, () => { props.onSelectAgent(agent); }); }}
        >
          {props.cells}
        </button>
      )}
      {isSidebar && dotKind === "unseen" ? (
        <SidebarStatusDot
          locale={locale} kind="unseen" name={displayName}
          onMarkRead={(e) => { e.stopPropagation(); focusAndRun(e.currentTarget, () => { props.onMarkReadAgent(agent); }); }}
        />
      ) : null}
    </div>
  );
}
