import {
  isAgentMachineReachable,
  type AgentSummary,
} from "@orca-board/contract";
import { t, type Locale, type LocalizedText } from "@orca-board/i18n";
import { memo, type ReactElement } from "react";
import { formatStatusDuration } from "../duration.ts";
import { formatAgentStatusLabel, formatProviderLabel } from "../labels.ts";

export interface AgentRowProps {
  readonly locale: Locale;
  readonly agent: AgentSummary;
  readonly referenceNowMs: number;
  readonly isMarkingRead: boolean;
  readonly onMarkRead: (agent: AgentSummary) => void;
}

function getRowActivityText(
  locale: Locale,
  agent: AgentSummary,
): LocalizedText | null {
  if (agent.activity !== null && agent.activity.length > 0) {
    return t(locale, "board.agent_activity", { activity: agent.activity });
  }
  return null;
}

function getStatusClassName(agent: AgentSummary): string {
  if (agent.status === "waiting") {
    return `status-badge status-badge--waiting status-badge--waiting-${agent.waitingKind}`;
  }
  return `status-badge status-badge--${agent.status}`;
}

function AgentActivityCell(props: {
  readonly locale: Locale;
  readonly agent: AgentSummary;
  readonly isMarkingRead: boolean;
  readonly canMarkRead: boolean;
}): ReactElement {
  const activityText = getRowActivityText(props.locale, props.agent);
  return (
    <span className="agent-cell agent-cell--activity">
      <span className="agent-activity-stack">
        {activityText !== null ? (
          <span className="agent-activity-text" title={activityText}>
            {activityText}
          </span>
        ) : null}
        {props.agent.status === "unreported" ? (
          <span className="agent-unreported-hint">
            {t(props.locale, "board.unreported_hint")}
          </span>
        ) : null}
      </span>
      {props.canMarkRead ? (
        <span className="agent-read-hint">
          {props.isMarkingRead
            ? t(props.locale, "board.marking_read")
            : t(props.locale, "board.mark_read_hint")}
        </span>
      ) : null}
    </span>
  );
}

function AgentRowCells(props: {
  readonly locale: Locale;
  readonly agent: AgentSummary;
  readonly referenceNowMs: number;
  readonly isMarkingRead: boolean;
  readonly canMarkRead: boolean;
}): ReactElement {
  const { locale, agent, referenceNowMs, isMarkingRead, canMarkRead } = props;
  const machineReachable = isAgentMachineReachable(agent);

  return (
    <>
      <span className="agent-cell agent-cell--name">
        <span className="agent-name-main">
          {t(locale, "board.agent_name", { name: agent.name })}
        </span>
        {agent.machineLabel !== null ? (
          <span className="machine-tag">
            {t(locale, "board.machine_label", { label: agent.machineLabel })}
          </span>
        ) : null}
        {!machineReachable ? (
          <span className="machine-unreachable-tag">
            {t(locale, "board.machine_unreachable")}
          </span>
        ) : null}
      </span>
      <span className="agent-cell agent-cell--provider">
        {formatProviderLabel(locale, agent.provider)}
      </span>
      <span className="agent-cell agent-cell--status">
        <span className={getStatusClassName(agent)}>
          {formatAgentStatusLabel(locale, agent)}
        </span>
      </span>
      <span className="agent-cell agent-cell--duration">
        {formatStatusDuration(locale, agent.statusSince, referenceNowMs)}
      </span>
      <AgentActivityCell
        locale={locale}
        agent={agent}
        isMarkingRead={isMarkingRead}
        canMarkRead={canMarkRead}
      />
    </>
  );
}

function AgentRowView(props: AgentRowProps): ReactElement {
  const { locale, agent, referenceNowMs, isMarkingRead, onMarkRead } = props;
  const canMarkRead = agent.status === "new_reply";
  const cells = (
    <AgentRowCells
      locale={locale}
      agent={agent}
      referenceNowMs={referenceNowMs}
      isMarkingRead={isMarkingRead}
      canMarkRead={canMarkRead}
    />
  );

  return (
    <li
      className="agent-row-item"
      data-testid={`agent-row-${agent.id}`}
      data-agent-status={agent.status}
    >
      {canMarkRead ? (
        <button
          type="button"
          className="agent-row agent-row--actionable"
          disabled={isMarkingRead}
          aria-label={t(locale, "board.mark_read_aria", { name: agent.name })}
          onClick={() => {
            onMarkRead(agent);
          }}
        >
          {cells}
        </button>
      ) : (
        <div className="agent-row" data-slot="agent-row-entry">
          {cells}
        </div>
      )}
    </li>
  );
}

export const AgentRow = memo(AgentRowView);
