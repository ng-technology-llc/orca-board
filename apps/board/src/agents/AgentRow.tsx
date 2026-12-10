import {
  isAgentMachineReachable,
  type AgentSummary,
} from "@orca-board/contract";
import { t, type Locale, type LocalizedText } from "@orca-board/i18n";
import { memo, type KeyboardEvent, type ReactElement } from "react";
import { formatStatusDuration } from "../shared/duration.ts";
import {
  focusEnclosingTreeItem,
  formatTerminalLabelSummary,
  TerminalLabelTags,
  TreeGuides,
  type TreeGuide,
} from "../shared/TerminalTreeParts.tsx";
import { formatAgentStatusLabel, formatProviderLabel } from "./labels.ts";

export interface AgentRowProps {
  readonly locale: Locale;
  readonly agent: AgentSummary;
  readonly depth?: number;
  readonly guides?: readonly TreeGuide[];
  readonly compact?: boolean;
  readonly referenceNowMs: number;
  readonly isMarkingRead: boolean;
  readonly isSelected: boolean;
  readonly tabIndex?: number;
  readonly onFocusRow?: () => void;
  readonly onKeyDownRow?: (event: KeyboardEvent<HTMLLIElement>) => void;
  readonly onMarkRead: (agent: AgentSummary) => void;
  readonly onSelectAgent: (agent: AgentSummary) => void;
}

function getRowActivityText(locale: Locale, agent: AgentSummary): LocalizedText | null {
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

function formatOpenAgentAriaLabel(locale: Locale, agent: AgentSummary): LocalizedText {
  const labels = formatTerminalLabelSummary(locale, agent.roleLabel, agent.groupLabel);
  if (labels !== null) {
    return t(locale, "board.open_conversation_with_labels_aria", { name: agent.name, labels });
  }
  return t(locale, "board.open_conversation_aria", { name: agent.name });
}

function AgentActivityCell(props: {
  readonly locale: Locale;
  readonly agent: AgentSummary;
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
    </span>
  );
}

function AgentRowCells(props: {
  readonly locale: Locale;
  readonly agent: AgentSummary;
  readonly guides: readonly TreeGuide[];
  readonly referenceNowMs: number;
}): ReactElement {
  const { locale, agent, guides, referenceNowMs } = props;
  const machineReachable = isAgentMachineReachable(agent);

  return (
    <>
      <span className="agent-cell agent-cell--name">
        <TreeGuides guides={guides} />
        <span className="agent-name-content">
          <span className="agent-name-main">
            {t(locale, "board.agent_name", { name: agent.name })}
          </span>
          <TerminalLabelTags
            locale={locale}
            roleLabel={agent.roleLabel}
            groupLabel={agent.groupLabel}
          />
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
      <AgentActivityCell locale={locale} agent={agent} />
    </>
  );
}

function AgentRowView(props: AgentRowProps): ReactElement {
  const {
    locale, agent, depth = 0, guides = [], compact = false, referenceNowMs, isMarkingRead,
    isSelected, tabIndex = -1, onFocusRow, onKeyDownRow, onMarkRead, onSelectAgent,
  } = props;
  const canMarkRead = agent.status === "new_reply";
  const markReadAria = t(locale, "board.mark_read_aria", { name: agent.name });
  const markReadLabel = compact
    ? t(locale, "board.mark_read_hint_compact")
    : t(locale, "board.mark_read_hint");

  return (
    <li
      className={`agent-row-item${isSelected ? " agent-row-item--selected" : ""}`}
      role="treeitem"
      aria-level={depth + 1}
      aria-selected={isSelected}
      tabIndex={tabIndex}
      data-terminal-id={agent.terminalId}
      data-testid={`agent-row-${agent.id}`}
      data-agent-status={agent.status}
      onFocus={onFocusRow}
      onKeyDown={onKeyDownRow}
    >
      <div className="agent-row-container">
        <button
          type="button"
          tabIndex={-1}
          className="agent-row agent-row--actionable"
          data-testid={`agent-open-${agent.id}`}
          aria-label={formatOpenAgentAriaLabel(locale, agent)}
          onClick={(event) => {
            onFocusRow?.();
            focusEnclosingTreeItem(event.currentTarget);
            onSelectAgent(agent);
          }}
        >
          <AgentRowCells
            locale={locale}
            agent={agent}
            guides={guides}
            referenceNowMs={referenceNowMs}
          />
        </button>
        {canMarkRead ? (
          <button
            type="button"
            tabIndex={-1}
            className="agent-read-hint"
            disabled={isMarkingRead}
            title={markReadAria}
            aria-label={markReadAria}
            onClick={() => { onMarkRead(agent); }}
          >
            {isMarkingRead ? t(locale, "board.marking_read") : markReadLabel}
          </button>
        ) : null}
      </div>
    </li>
  );
}

export const AgentRow = memo(AgentRowView);
