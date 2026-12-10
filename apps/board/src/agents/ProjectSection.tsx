import type {
  AgentId,
  AgentSummary,
  PlainTerminalSummary,
  TerminalId,
} from "@orca-board/contract";
import { t, type Locale } from "@orca-board/i18n";
import {
  memo,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
} from "react";
import {
  focusEnclosingTreeItem,
  TreeGuides,
  type TreeGuide,
} from "../shared/TerminalTreeParts.tsx";
import { PlainTerminalRow } from "../terminals/PlainTerminalsSection.tsx";
import { AgentRow } from "./AgentRow.tsx";
import {
  findSelectedRowIndex,
  flattenProjectTreeRows,
  resolveActiveRowKey,
  resolveTreeKeyAction,
  type FlatTreeRow,
  type TreeKeyAction,
} from "./terminal-tree-rows.ts";
import type { ProjectTreeSection } from "./terminal-tree.ts";

export interface ProjectSectionProps {
  readonly locale: Locale;
  readonly section: ProjectTreeSection;
  readonly isSidebar: boolean;
  readonly expandedToggleIds: ReadonlySet<string>;
  readonly referenceNowMs: number;
  readonly selectedAgentId: AgentId | null;
  readonly selectedTerminalId: TerminalId | null;
  readonly onTogglePlainGroup: (toggleId: string) => void;
  readonly onSelectAgent: (agent: AgentSummary) => void;
  readonly onMarkReadAgent: (agent: AgentSummary) => void;
  readonly onSelectTerminal: (terminal: PlainTerminalSummary) => void;
}

function PlainToggleRow(props: {
  readonly locale: Locale;
  readonly toggleId: string;
  readonly isProjectRoot: boolean;
  readonly count: number;
  readonly expanded: boolean;
  readonly depth: number;
  readonly guides: readonly TreeGuide[];
  readonly tabIndex: number;
  readonly onFocusRow: () => void;
  readonly onKeyDownRow: (event: KeyboardEvent<HTMLLIElement>) => void;
  readonly onToggle: (toggleId: string) => void;
}): ReactElement {
  return (
    <li
      className={`tree-plain-toggle-item${props.isProjectRoot ? " tree-plain-toggle-item--root" : ""}`}
      role="treeitem"
      aria-level={props.depth + 1}
      aria-expanded={props.expanded}
      aria-selected={false}
      tabIndex={props.tabIndex}
      onFocus={props.onFocusRow}
      onKeyDown={props.onKeyDownRow}
    >
      <button
        type="button"
        tabIndex={-1}
        className={`plain-terminals-toggle${props.isProjectRoot ? "" : " tree-plain-toggle"}`}
        aria-expanded={props.expanded}
        data-testid={`plain-terminals-toggle-${props.toggleId}`}
        onClick={(event) => {
          props.onFocusRow();
          focusEnclosingTreeItem(event.currentTarget);
          props.onToggle(props.toggleId);
        }}
      >
        <TreeGuides guides={props.guides} />
        <span className="tree-plain-toggle-content">
          <span
            className={`disclosure-chevron${props.expanded ? " disclosure-chevron--open" : ""}`}
            aria-hidden="true"
          />
          <span>
            {t(props.locale, "board.plain_terminals_toggle", { count: props.count })}
          </span>
        </span>
      </button>
    </li>
  );
}

function TreeRowItem(props: {
  readonly locale: Locale;
  readonly row: FlatTreeRow;
  readonly isSidebar: boolean;
  readonly referenceNowMs: number;
  readonly selectedAgentId: AgentId | null;
  readonly selectedTerminalId: TerminalId | null;
  readonly tabIndex: number;
  readonly onFocusRow: () => void;
  readonly onKeyDownRow: (event: KeyboardEvent<HTMLLIElement>) => void;
  readonly onSelectAgent: (agent: AgentSummary) => void;
  readonly onMarkReadAgent: (agent: AgentSummary) => void;
  readonly onSelectTerminal: (terminal: PlainTerminalSummary) => void;
  readonly onTogglePlainGroup: (toggleId: string) => void;
}): ReactElement {
  const { row, locale } = props;
  if (row.kind === "plain_toggle") {
    return (
      <PlainToggleRow
        locale={locale} toggleId={row.toggleId} isProjectRoot={row.isProjectRoot}
        count={row.count} expanded={row.expanded} depth={row.depth} guides={row.guides}
        tabIndex={props.tabIndex} onFocusRow={props.onFocusRow}
        onKeyDownRow={props.onKeyDownRow} onToggle={props.onTogglePlainGroup}
      />
    );
  }
  if (row.node.item.kind === "agent") {
    const { agent } = row.node.item;
    return (
      <AgentRow
        locale={locale} agent={agent} isSidebar={props.isSidebar} depth={row.depth} guides={row.guides}
        referenceNowMs={props.referenceNowMs}
        isSelected={props.selectedAgentId === agent.id}
        tabIndex={props.tabIndex} onFocusRow={props.onFocusRow}
        onKeyDownRow={props.onKeyDownRow}
        onSelectAgent={props.onSelectAgent}
        onMarkReadAgent={props.onMarkReadAgent}
      />
    );
  }
  return (
    <PlainTerminalRow
      locale={locale} terminal={row.node.item.terminal} isSidebar={props.isSidebar}
      depth={row.depth} guides={row.guides}
      inCollapsedRootGroup={row.inCollapsedRootGroup}
      selected={props.selectedTerminalId === row.node.item.terminal.id}
      tabIndex={props.tabIndex} onFocusRow={props.onFocusRow}
      onKeyDownRow={props.onKeyDownRow} onSelect={props.onSelectTerminal}
    />
  );
}

function projectDisplayName(locale: Locale, project: ProjectTreeSection["project"]): string {
  return project.kind === "other"
    ? t(locale, "board.project_other_name")
    : project.name;
}

function ProjectHeader(props: {
  readonly locale: Locale;
  readonly section: ProjectTreeSection;
}): ReactElement {
  const { locale, section } = props;
  return (
    <header className="project-header">
      <div className="project-header-main">
        <h2 className="project-name">
          {section.project.kind === "other"
            ? t(locale, "board.project_other_name")
            : t(locale, "board.project_title", { name: section.project.name })}
        </h2>
        {section.waitingCount > 0 ? (
          <span
            className="project-waiting-badge"
            data-testid={`project-waiting-mark-${section.project.id}`}
          >
            {t(locale, "board.project_waiting_badge", { count: section.waitingCount })}
          </span>
        ) : null}
      </div>
      <span className="project-agent-count">
        {section.agentCount > 0
          ? t(locale, "board.project_agent_count", { count: section.agentCount })
          : t(locale, "board.project_terminal_count", { count: section.plainCount })}
      </span>
    </header>
  );
}

function ProjectTableHeader(props: {
  readonly locale: Locale;
  readonly hasAgents: boolean;
}): ReactElement | null {
  if (!props.hasAgents) return null;
  return (
    <div className="agent-list-head" aria-hidden="true">
      <span>{t(props.locale, "board.col_name")}</span>
      <span>{t(props.locale, "board.col_provider")}</span>
      <span>{t(props.locale, "board.col_status")}</span>
      <span>{t(props.locale, "board.col_duration")}</span>
      <span>{t(props.locale, "board.col_activity")}</span>
    </div>
  );
}

function focusTreeChild(list: HTMLUListElement | null, index: number): void {
  const target = list?.children.item(index);
  if (target instanceof HTMLElement) target.focus();
}

function dispatchTreeAction(
  action: TreeKeyAction,
  handlers: {
    readonly focusIndex: (rowKey: string, index: number) => void;
    readonly togglePlainGroup: (toggleId: string) => void;
    readonly onSelectAgent: (agent: AgentSummary) => void;
    readonly onMarkReadAgent: (agent: AgentSummary) => void;
    readonly onSelectTerminal: (terminal: PlainTerminalSummary) => void;
  },
): void {
  if (action.type === "focus") {
    handlers.focusIndex(action.rowKey, action.index);
  } else if (action.type === "toggle") {
    handlers.togglePlainGroup(action.toggleId);
  } else if (action.type === "mark_read") {
    handlers.onMarkReadAgent(action.agent);
  } else if (action.row.kind === "plain_toggle") {
    handlers.togglePlainGroup(action.row.toggleId);
  } else if (action.row.node.item.kind === "agent") {
    handlers.onSelectAgent(action.row.node.item.agent);
  } else {
    handlers.onSelectTerminal(action.row.node.item.terminal);
  }
}

function ProjectSectionView(props: ProjectSectionProps): ReactElement {
  const {
    locale, section, isSidebar, expandedToggleIds,
    onTogglePlainGroup, onSelectAgent, onMarkReadAgent, onSelectTerminal,
  } = props;
  const [focusedRowKey, setFocusedRowKey] = useState<string | null>(null);
  const treeRef = useRef<HTMLUListElement>(null);

  const rows = useMemo(() => flattenProjectTreeRows(section, expandedToggleIds), [section, expandedToggleIds]);
  const selectedIndex = findSelectedRowIndex(rows, props.selectedAgentId, props.selectedTerminalId);
  const activeRowKey = resolveActiveRowKey(rows, focusedRowKey, selectedIndex);

  const handleKeyDown = (index: number, event: KeyboardEvent<HTMLLIElement>): void => {
    const action = resolveTreeKeyAction(rows, index, event.key, { allowMarkRead: isSidebar });
    if (action === null) {
      if (event.key === " " && event.target === event.currentTarget) event.preventDefault();
      return;
    }
    if ((action.type === "activate" || action.type === "mark_read") && event.target !== event.currentTarget) return;
    event.preventDefault();
    dispatchTreeAction(action, {
      focusIndex: (rowKey, targetIndex) => {
        setFocusedRowKey(rowKey);
        focusTreeChild(treeRef.current, targetIndex);
      },
      togglePlainGroup: onTogglePlainGroup, onSelectAgent, onMarkReadAgent, onSelectTerminal,
    });
  };

  const displayName = projectDisplayName(locale, section.project);
  return (
    <section
      className={`project-section${section.waitingCount > 0 ? " project-section--waiting" : ""}`}
      data-testid={`project-section-${section.project.id}`}
      data-project-name={displayName}
    >
      <ProjectHeader locale={locale} section={section} />
      <div className="project-table-scroll">
        <ProjectTableHeader locale={locale} hasAgents={section.agentCount > 0} />
        <ul
          ref={treeRef}
          className="agent-list terminal-tree-list"
          role="tree"
          aria-label={t(locale, "board.terminal_tree_aria", { name: displayName })}
        >
          {rows.map((row, index) => (
            <TreeRowItem
              key={row.key} locale={locale} row={row} isSidebar={isSidebar}
              referenceNowMs={props.referenceNowMs}
              selectedAgentId={props.selectedAgentId} selectedTerminalId={props.selectedTerminalId}
              tabIndex={row.key === activeRowKey ? 0 : -1}
              onFocusRow={() => { setFocusedRowKey(row.key); }}
              onKeyDownRow={(event) => { handleKeyDown(index, event); }}
              onSelectAgent={onSelectAgent}
              onMarkReadAgent={onMarkReadAgent}
              onSelectTerminal={onSelectTerminal} onTogglePlainGroup={onTogglePlainGroup}
            />
          ))}
        </ul>
      </div>
    </section>
  );
}

export const ProjectSection = memo(ProjectSectionView);
