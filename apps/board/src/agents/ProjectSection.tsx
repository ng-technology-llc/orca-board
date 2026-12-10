import type {
  AgentId,
  AgentSummary,
  PlainTerminalSummary,
  TerminalId,
} from "@orca-board/contract";
import { t, type Locale } from "@orca-board/i18n";
import { memo, useMemo, useState, type ReactElement } from "react";
import { TreeGuides, type TreeGuide } from "../shared/TerminalTreeParts.tsx";
import {
  PlainTerminalRow,
  PlainTerminalsSection,
  type PlainTerminalTreeRow,
} from "../terminals/PlainTerminalsSection.tsx";
import { AgentRow } from "./AgentRow.tsx";
import {
  flattenPlainSubtreeNodes,
  flattenVisibleTreeNodes,
  type FlatTreeRow,
  type ProjectTreeSection,
} from "./terminal-tree.ts";

export interface ProjectSectionProps {
  readonly locale: Locale;
  readonly section: ProjectTreeSection;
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
  readonly parentTerminalId: TerminalId;
  readonly count: number;
  readonly expanded: boolean;
  readonly guides: readonly TreeGuide[];
  readonly onToggle: (parentTerminalId: TerminalId) => void;
}): ReactElement {
  return (
    <li className="tree-plain-toggle-item">
      <button
        type="button"
        className="plain-terminals-toggle tree-plain-toggle"
        aria-expanded={props.expanded}
        data-testid={`plain-terminals-toggle-${props.parentTerminalId}`}
        onClick={() => {
          props.onToggle(props.parentTerminalId);
        }}
      >
        <TreeGuides guides={props.guides} />
        <span
          className={`disclosure-chevron${props.expanded ? " disclosure-chevron--open" : ""}`}
          aria-hidden="true"
        />
        <span>
          {t(props.locale, "board.plain_terminals_toggle", { count: props.count })}
        </span>
      </button>
    </li>
  );
}

function TreeRowItem(props: {
  readonly locale: Locale;
  readonly row: FlatTreeRow;
  readonly referenceNowMs: number;
  readonly markingAgentIds: ReadonlySet<AgentId>;
  readonly selectedAgentId: AgentId | null;
  readonly selectedTerminalId: TerminalId | null;
  readonly onMarkRead: (agent: AgentSummary) => void;
  readonly onSelectAgent: (agent: AgentSummary) => void;
  readonly onSelectTerminal: (terminal: PlainTerminalSummary) => void;
  readonly onTogglePlainChildren: (parentTerminalId: TerminalId) => void;
}): ReactElement {
  const { row, locale } = props;
  if (row.kind === "plain_toggle") {
    return (
      <PlainToggleRow
        locale={locale}
        parentTerminalId={row.parentTerminalId}
        count={row.count}
        expanded={row.expanded}
        guides={row.guides}
        onToggle={props.onTogglePlainChildren}
      />
    );
  }
  if (row.item.kind === "agent") {
    const { agent } = row.item;
    return (
      <AgentRow
        locale={locale}
        agent={agent}
        depth={row.depth}
        guides={row.guides}
        referenceNowMs={props.referenceNowMs}
        isMarkingRead={props.markingAgentIds.has(agent.id)}
        isSelected={props.selectedAgentId === agent.id}
        onMarkRead={props.onMarkRead}
        onSelectAgent={props.onSelectAgent}
      />
    );
  }
  return (
    <PlainTerminalRow
      locale={locale}
      terminal={row.item.terminal}
      depth={row.depth}
      guides={row.guides}
      selected={props.selectedTerminalId === row.item.terminal.id}
      onSelect={props.onSelectTerminal}
    />
  );
}

function ProjectTreeTable(props: {
  readonly locale: Locale;
  readonly rows: readonly FlatTreeRow[];
  readonly hasAgents: boolean;
  readonly referenceNowMs: number;
  readonly markingAgentIds: ReadonlySet<AgentId>;
  readonly selectedAgentId: AgentId | null;
  readonly selectedTerminalId: TerminalId | null;
  readonly onMarkRead: (agent: AgentSummary) => void;
  readonly onSelectAgent: (agent: AgentSummary) => void;
  readonly onSelectTerminal: (terminal: PlainTerminalSummary) => void;
  readonly onTogglePlainChildren: (parentTerminalId: TerminalId) => void;
}): ReactElement | null {
  if (props.rows.length === 0) return null;
  return (
    <div className="project-table-scroll">
      {props.hasAgents ? (
        <div className="agent-list-head" aria-hidden="true">
          <span>{t(props.locale, "board.col_name")}</span>
          <span>{t(props.locale, "board.col_provider")}</span>
          <span>{t(props.locale, "board.col_status")}</span>
          <span>{t(props.locale, "board.col_duration")}</span>
          <span>{t(props.locale, "board.col_activity")}</span>
        </div>
      ) : null}
      <ul className="agent-list terminal-tree-list" role="tree">
        {props.rows.map((row) => (
          <TreeRowItem
            key={row.key}
            locale={props.locale}
            row={row}
            referenceNowMs={props.referenceNowMs}
            markingAgentIds={props.markingAgentIds}
            selectedAgentId={props.selectedAgentId}
            selectedTerminalId={props.selectedTerminalId}
            onMarkRead={props.onMarkRead}
            onSelectAgent={props.onSelectAgent}
            onSelectTerminal={props.onSelectTerminal}
            onTogglePlainChildren={props.onTogglePlainChildren}
          />
        ))}
      </ul>
    </div>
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

function toPlainTreeRows(section: ProjectTreeSection): readonly PlainTerminalTreeRow[] {
  const rows: PlainTerminalTreeRow[] = [];
  for (const row of flattenPlainSubtreeNodes(section.collapsedPlainRoots)) {
    if (row.kind === "terminal" && row.item.kind === "plain") {
      rows.push({ terminal: row.item.terminal, depth: row.depth, guides: row.guides });
    }
  }
  return rows;
}

function ProjectSectionView(props: ProjectSectionProps): ReactElement {
  const { locale, section } = props;
  const [expandedParentIds, setExpandedParentIds] = useState<ReadonlySet<TerminalId>>(
    () => new Set(),
  );
  const visibleRows = useMemo(
    () => flattenVisibleTreeNodes(section.visibleRoots, expandedParentIds),
    [section.visibleRoots, expandedParentIds],
  );
  const collapsedRootRows = useMemo(() => toPlainTreeRows(section), [section]);

  const togglePlainChildren = (parentTerminalId: TerminalId): void => {
    setExpandedParentIds((prev) => {
      const next = new Set(prev);
      if (next.has(parentTerminalId)) next.delete(parentTerminalId);
      else next.add(parentTerminalId);
      return next;
    });
  };

  return (
    <section
      className={`project-section${section.waitingCount > 0 ? " project-section--waiting" : ""}`}
      data-testid={`project-section-${section.project.id}`}
      data-project-name={section.project.name}
    >
      <ProjectHeader locale={locale} section={section} />
      <ProjectTreeTable
        locale={locale}
        rows={visibleRows}
        hasAgents={section.agentCount > 0}
        referenceNowMs={props.referenceNowMs}
        markingAgentIds={props.markingAgentIds}
        selectedAgentId={props.selectedAgentId}
        selectedTerminalId={props.selectedTerminalId}
        onMarkRead={props.onMarkRead}
        onSelectAgent={props.onSelectAgent}
        onSelectTerminal={props.onSelectTerminal}
        onTogglePlainChildren={togglePlainChildren}
      />
      <PlainTerminalsSection
        locale={locale}
        projectId={section.project.id}
        rows={collapsedRootRows}
        totalCount={section.collapsedPlainCount}
        selectedTerminalId={props.selectedTerminalId}
        onSelectTerminal={props.onSelectTerminal}
      />
    </section>
  );
}

export const ProjectSection = memo(ProjectSectionView);
