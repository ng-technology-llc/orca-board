import type {
  AgentId,
  AgentSummary,
  PlainTerminalSummary,
  TerminalId,
} from "@orca-board/contract";
import { t, type Locale } from "@orca-board/i18n";
import {
  memo,
  useEffect,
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
  readonly isSidebar?: boolean;
  readonly referenceNowMs: number;
  readonly markingAgentIds: ReadonlySet<AgentId>;
  readonly selectedAgentId: AgentId | null;
  readonly selectedTerminalId: TerminalId | null;
  readonly onMarkRead: (agent: AgentSummary) => void;
  readonly onSelectAgent: (agent: AgentSummary) => void;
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
  readonly compact: boolean;
  readonly referenceNowMs: number;
  readonly markingAgentIds: ReadonlySet<AgentId>;
  readonly selectedAgentId: AgentId | null;
  readonly selectedTerminalId: TerminalId | null;
  readonly tabIndex: number;
  readonly onFocusRow: () => void;
  readonly onKeyDownRow: (event: KeyboardEvent<HTMLLIElement>) => void;
  readonly onMarkRead: (agent: AgentSummary) => void;
  readonly onSelectAgent: (agent: AgentSummary) => void;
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
        locale={locale} agent={agent} depth={row.depth} guides={row.guides}
        compact={props.compact} referenceNowMs={props.referenceNowMs}
        isMarkingRead={props.markingAgentIds.has(agent.id)}
        isSelected={props.selectedAgentId === agent.id}
        tabIndex={props.tabIndex} onFocusRow={props.onFocusRow}
        onKeyDownRow={props.onKeyDownRow} onMarkRead={props.onMarkRead}
        onSelectAgent={props.onSelectAgent}
      />
    );
  }
  return (
    <PlainTerminalRow
      locale={locale} terminal={row.node.item.terminal} depth={row.depth} guides={row.guides}
      inCollapsedRootGroup={row.inCollapsedRootGroup}
      selected={props.selectedTerminalId === row.node.item.terminal.id}
      tabIndex={props.tabIndex} onFocusRow={props.onFocusRow}
      onKeyDownRow={props.onKeyDownRow} onSelect={props.onSelectTerminal}
    />
  );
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
          {t(locale, "board.project_title", { name: section.project.name })}
        </h2>
        {section.waitingCount > 0 ? (
          <span className="project-waiting-badge">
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

function toggleIdInSet(prev: ReadonlySet<string>, toggleId: string): ReadonlySet<string> {
  const next = new Set(prev);
  if (next.has(toggleId)) next.delete(toggleId);
  else next.add(toggleId);
  return next;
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
    readonly onSelectTerminal: (terminal: PlainTerminalSummary) => void;
  },
): void {
  if (action.type === "focus") {
    handlers.focusIndex(action.rowKey, action.index);
  } else if (action.type === "toggle") {
    handlers.togglePlainGroup(action.toggleId);
  } else if (action.row.kind === "plain_toggle") {
    handlers.togglePlainGroup(action.row.toggleId);
  } else if (action.row.node.item.kind === "agent") {
    handlers.onSelectAgent(action.row.node.item.agent);
  } else {
    handlers.onSelectTerminal(action.row.node.item.terminal);
  }
}

function useRestoreSidebarFocus(
  isSidebar: boolean,
  selectedIndex: number,
  treeRef: { readonly current: HTMLUListElement | null },
): void {
  useEffect(() => {
    if (!isSidebar || selectedIndex < 0) return;
    if (document.activeElement === null || document.activeElement === document.body) {
      focusTreeChild(treeRef.current, selectedIndex);
    }
  }, [isSidebar, selectedIndex, treeRef]);
}

function ProjectSectionView(props: ProjectSectionProps): ReactElement {
  const { locale, section, isSidebar = false, onSelectAgent, onSelectTerminal } = props;
  const [expandedToggleIds, setExpandedToggleIds] = useState<ReadonlySet<string>>(() => new Set());
  const [focusedRowKey, setFocusedRowKey] = useState<string | null>(null);
  const treeRef = useRef<HTMLUListElement>(null);

  const rows = useMemo(() => flattenProjectTreeRows(section, expandedToggleIds), [section, expandedToggleIds]);
  const selectedIndex = findSelectedRowIndex(rows, props.selectedAgentId, props.selectedTerminalId);
  const activeRowKey = resolveActiveRowKey(rows, focusedRowKey, selectedIndex);
  useRestoreSidebarFocus(isSidebar, selectedIndex, treeRef);

  const togglePlainGroup = (toggleId: string): void => {
    setExpandedToggleIds((prev) => toggleIdInSet(prev, toggleId));
  };

  const handleKeyDown = (index: number, event: KeyboardEvent<HTMLLIElement>): void => {
    const action = resolveTreeKeyAction(rows, index, event.key);
    if (action === null || (action.type === "activate" && event.target !== event.currentTarget)) return;
    event.preventDefault();
    dispatchTreeAction(action, {
      focusIndex: (rowKey, targetIndex) => {
        setFocusedRowKey(rowKey);
        focusTreeChild(treeRef.current, targetIndex);
      },
      togglePlainGroup, onSelectAgent, onSelectTerminal,
    });
  };

  return (
    <section
      className={`project-section${section.waitingCount > 0 ? " project-section--waiting" : ""}`}
      data-testid={`project-section-${section.project.id}`}
      data-project-name={section.project.name}
    >
      <ProjectHeader locale={locale} section={section} />
      <div className="project-table-scroll">
        <ProjectTableHeader locale={locale} hasAgents={section.agentCount > 0} />
        <ul
          ref={treeRef}
          className="agent-list terminal-tree-list"
          role="tree"
          aria-label={t(locale, "board.terminal_tree_aria", { name: section.project.name })}
        >
          {rows.map((row, index) => (
            <TreeRowItem
              key={row.key} locale={locale} row={row} compact={isSidebar}
              referenceNowMs={props.referenceNowMs} markingAgentIds={props.markingAgentIds}
              selectedAgentId={props.selectedAgentId} selectedTerminalId={props.selectedTerminalId}
              tabIndex={row.key === activeRowKey ? 0 : -1}
              onFocusRow={() => { setFocusedRowKey(row.key); }}
              onKeyDownRow={(event) => { handleKeyDown(index, event); }}
              onMarkRead={props.onMarkRead} onSelectAgent={onSelectAgent}
              onSelectTerminal={onSelectTerminal} onTogglePlainGroup={togglePlainGroup}
            />
          ))}
        </ul>
      </div>
    </section>
  );
}

export const ProjectSection = memo(ProjectSectionView);
