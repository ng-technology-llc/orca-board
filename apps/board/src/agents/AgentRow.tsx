import {
  isAgentMachineReachable,
  type AgentSummary,
} from "@orca-board/contract";
import { t, type Locale, type LocalizedText } from "@orca-board/i18n";
import { memo, type KeyboardEvent, type ReactElement } from "react";
import { formatStatusDuration } from "../shared/duration.ts";
import {
  focusEnclosingTreeItem,
  formatSidebarRowAriaLabel,
  formatSidebarRowTitle,
  formatTerminalLabelSummary,
  resolveAgentDotKind,
  SidebarStatusDot,
  TerminalLabelTags,
  TreeGuides,
  type TreeGuide,
} from "../shared/TerminalTreeParts.tsx";
import { formatAgentStatusLabel, formatProviderLabel } from "./labels.ts";

export interface AgentRowProps {
  readonly locale: Locale;
  readonly agent: AgentSummary;
  readonly isSidebar: boolean;
  readonly depth?: number;
  readonly guides?: readonly TreeGuide[];
  readonly referenceNowMs: number;
  readonly isSelected: boolean;
  readonly tabIndex?: number;
  readonly onFocusRow?: () => void;
  readonly onKeyDownRow?: (event: KeyboardEvent<HTMLLIElement>) => void;
  readonly onSelectAgent: (agent: AgentSummary) => void;
  readonly onMarkReadAgent: (agent: AgentSummary) => void;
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

function AgentNameCell(props: {
  readonly locale: Locale;
  readonly agent: AgentSummary;
  readonly guides: readonly TreeGuide[];
}): ReactElement {
  const { locale, agent, guides } = props;
  const machineReachable = isAgentMachineReachable(agent);

  return (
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
  );
}

function AgentOverviewCells(props: {
  readonly locale: Locale;
  readonly agent: AgentSummary;
  readonly guides: readonly TreeGuide[];
  readonly referenceNowMs: number;
}): ReactElement {
  const { locale, agent, guides, referenceNowMs } = props;

  return (
    <>
      <AgentNameCell locale={locale} agent={agent} guides={guides} />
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

function AgentStatusDotSlot(props: {
  readonly locale: Locale;
  readonly agent: AgentSummary;
  readonly dotKind: ReturnType<typeof resolveAgentDotKind>;
  readonly onFocusRow: (() => void) | undefined;
  readonly onMarkReadAgent: (agent: AgentSummary) => void;
}): ReactElement {
  const { locale, agent, dotKind, onFocusRow, onMarkReadAgent } = props;
  return (
    <span className="agent-cell agent-cell--status">
      <SidebarStatusDot
        locale={locale}
        kind={dotKind}
        name={agent.name}
        onMarkRead={
          dotKind === "unseen"
            ? (event) => {
                event.stopPropagation();
                onFocusRow?.();
                focusEnclosingTreeItem(event.currentTarget);
                onMarkReadAgent(agent);
              }
            : undefined
        }
      />
    </span>
  );
}

function AgentRowView(props: AgentRowProps): ReactElement {
  const {
    locale, agent, isSidebar, depth = 0, guides = [], referenceNowMs,
    isSelected, tabIndex = -1, onFocusRow, onKeyDownRow, onSelectAgent, onMarkReadAgent,
  } = props;
  const statusText = formatAgentStatusLabel(locale, agent);
  const dotKind = resolveAgentDotKind(agent.status);
  const labelSummary = formatTerminalLabelSummary(locale, agent.roleLabel, agent.groupLabel);
  const rowTitle = isSidebar
    ? formatSidebarRowTitle(locale, statusText, agent.roleLabel, agent.groupLabel)
    : (labelSummary ?? undefined);

  return (
    <li
      className={`agent-row-item${isSelected ? " agent-row-item--selected" : ""}`}
      role="treeitem"
      aria-level={depth + 1}
      aria-selected={isSelected}
      aria-label={isSidebar ? formatSidebarRowAriaLabel(locale, agent.name, statusText, agent.roleLabel, agent.groupLabel) : undefined}
      aria-keyshortcuts={dotKind === "unseen" ? "Space" : undefined}
      tabIndex={tabIndex}
      data-terminal-id={agent.terminalId}
      data-testid={`agent-row-${agent.id}`}
      data-agent-status={agent.status}
      onFocus={onFocusRow}
      onKeyDown={onKeyDownRow}
    >
      <div className="agent-row-container" title={isSidebar ? rowTitle : undefined}>
        <button
          type="button"
          tabIndex={-1}
          className="agent-row agent-row--actionable"
          data-testid={`agent-open-${agent.id}`}
          title={rowTitle}
          aria-label={formatOpenAgentAriaLabel(locale, agent)}
          onClick={(event) => {
            onFocusRow?.();
            focusEnclosingTreeItem(event.currentTarget);
            onSelectAgent(agent);
          }}
        >
          {isSidebar ? (
            <AgentNameCell locale={locale} agent={agent} guides={guides} />
          ) : (
            <AgentOverviewCells locale={locale} agent={agent} guides={guides} referenceNowMs={referenceNowMs} />
          )}
        </button>
        {isSidebar ? (
          <AgentStatusDotSlot
            locale={locale}
            agent={agent}
            dotKind={dotKind}
            onFocusRow={onFocusRow}
            onMarkReadAgent={onMarkReadAgent}
          />
        ) : null}
      </div>
    </li>
  );
}

export const AgentRow = memo(AgentRowView);
