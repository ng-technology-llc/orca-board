import type { AgentId, AgentSummary, ProjectGroup } from "@orca-board/contract";
import { t, type Locale } from "@orca-board/i18n";
import { memo, type ReactElement } from "react";
import { AgentRow } from "./AgentRow.tsx";

export interface ProjectSectionProps {
  readonly locale: Locale;
  readonly group: ProjectGroup;
  readonly referenceNowMs: number;
  readonly markingAgentIds: ReadonlySet<AgentId>;
  readonly onMarkRead: (agent: AgentSummary) => void;
}

function ProjectSectionView(props: ProjectSectionProps): ReactElement {
  const { locale, group, referenceNowMs, markingAgentIds, onMarkRead } = props;
  const waitingCount = group.agents.filter(
    (agent) => agent.status === "waiting",
  ).length;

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
              {t(locale, "board.project_waiting_badge", {
                count: waitingCount,
              })}
            </span>
          ) : null}
        </div>
        <span className="project-agent-count">
          {t(locale, "board.project_agent_count", {
            count: group.agents.length,
          })}
        </span>
      </header>

      <div className="project-table-scroll">
        <div className="agent-list-head" aria-hidden="true">
          <span>{t(locale, "board.col_name")}</span>
          <span>{t(locale, "board.col_provider")}</span>
          <span>{t(locale, "board.col_status")}</span>
          <span>{t(locale, "board.col_duration")}</span>
          <span>{t(locale, "board.col_activity")}</span>
        </div>

        <ul className="agent-list">
          {group.agents.map((agent) => (
            <AgentRow
              key={agent.id}
              locale={locale}
              agent={agent}
              referenceNowMs={referenceNowMs}
              isMarkingRead={markingAgentIds.has(agent.id)}
              onMarkRead={onMarkRead}
            />
          ))}
        </ul>
      </div>

      <div className="project-footer-slot" data-slot="future-plain-terminals" />
    </section>
  );
}

export const ProjectSection = memo(ProjectSectionView);
