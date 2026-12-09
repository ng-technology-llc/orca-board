import type {
  AgentId,
  AgentSummary,
  PlainTerminalSummary,
  ProjectGroup,
  TerminalId,
} from "@orca-board/contract";
import { t, type Locale } from "@orca-board/i18n";
import { memo, type ReactElement } from "react";
import { AgentRow } from "./AgentRow.tsx";
import { PlainTerminalsSection } from "../terminals/PlainTerminalsSection.tsx";

export interface ProjectSectionProps {
  readonly locale: Locale;
  readonly group: ProjectGroup;
  readonly referenceNowMs: number;
  readonly markingAgentIds: ReadonlySet<AgentId>;
  readonly selectedAgentId: AgentId | null;
  readonly selectedTerminalId: TerminalId | null;
  readonly onMarkRead: (agent: AgentSummary) => void;
  readonly onSelectAgent: (agent: AgentSummary) => void;
  readonly onSelectTerminal: (terminal: PlainTerminalSummary) => void;
}

function ProjectAgentTable(props: {
  readonly locale: Locale;
  readonly agents: readonly AgentSummary[];
  readonly referenceNowMs: number;
  readonly markingAgentIds: ReadonlySet<AgentId>;
  readonly selectedAgentId: AgentId | null;
  readonly onMarkRead: (agent: AgentSummary) => void;
  readonly onSelectAgent: (agent: AgentSummary) => void;
}): ReactElement | null {
  if (props.agents.length === 0) return null;
  return (
    <div className="project-table-scroll">
      <div className="agent-list-head" aria-hidden="true">
        <span>{t(props.locale, "board.col_name")}</span>
        <span>{t(props.locale, "board.col_provider")}</span>
        <span>{t(props.locale, "board.col_status")}</span>
        <span>{t(props.locale, "board.col_duration")}</span>
        <span>{t(props.locale, "board.col_activity")}</span>
      </div>
      <ul className="agent-list">
        {props.agents.map((agent) => (
          <AgentRow
            key={agent.id}
            locale={props.locale}
            agent={agent}
            referenceNowMs={props.referenceNowMs}
            isMarkingRead={props.markingAgentIds.has(agent.id)}
            isSelected={props.selectedAgentId === agent.id}
            onMarkRead={props.onMarkRead}
            onSelectAgent={props.onSelectAgent}
          />
        ))}
      </ul>
    </div>
  );
}

function ProjectSectionView(props: ProjectSectionProps): ReactElement {
  const { locale, group } = props;
  const waitingCount = group.agents.filter((a) => a.status === "waiting").length;
  const plainTerminals = group.terminals ?? [];

  return (
    <section
      className={`project-section${waitingCount > 0 ? " project-section--waiting" : ""}`}
      data-testid={`project-section-${group.id}`}
      data-project-name={group.name}
    >
      <header className="project-header">
        <div className="project-header-main">
          <h2 className="project-name">
            {t(locale, "board.project_title", { name: group.name })}
          </h2>
          {waitingCount > 0 ? (
            <span className="project-waiting-badge">
              {t(locale, "board.project_waiting_badge", { count: waitingCount })}
            </span>
          ) : null}
        </div>
        <span className="project-agent-count">
          {group.agents.length > 0
            ? t(locale, "board.project_agent_count", { count: group.agents.length })
            : t(locale, "board.project_terminal_count", { count: plainTerminals.length })}
        </span>
      </header>
      <ProjectAgentTable
        locale={locale}
        agents={group.agents}
        referenceNowMs={props.referenceNowMs}
        markingAgentIds={props.markingAgentIds}
        selectedAgentId={props.selectedAgentId}
        onMarkRead={props.onMarkRead}
        onSelectAgent={props.onSelectAgent}
      />
      <PlainTerminalsSection
        locale={locale}
        projectId={group.id}
        terminals={plainTerminals}
        selectedTerminalId={props.selectedTerminalId}
        onSelectTerminal={props.onSelectTerminal}
      />
    </section>
  );
}

export const ProjectSection = memo(ProjectSectionView);
