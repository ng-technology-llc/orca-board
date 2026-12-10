import {
  isAgentMachineReachable,
  type AgentSummary,
} from "@orca-board/contract";
import { t, type Locale, type LocalizedText } from "@orca-board/i18n";
import {
  memo,
  useRef,
  type KeyboardEvent,
  type ReactElement,
} from "react";
import { formatStatusDuration } from "../shared/duration.ts";
import {
  AgentStatusBadge,
  focusEnclosingTreeItem,
  formatSidebarRowAriaLabel,
  formatSidebarRowTitle,
  formatTerminalFamilyLabel,
  formatTerminalLabelSummary,
  resolveAgentDotKind,
  resolveTreeRowLabels,
  SidebarStatusDot,
  TerminalFamilyIcon,
  TerminalLabelTags,
  TreeGuides,
  type TreeGuide,
} from "../terminals/TerminalTreeParts.tsx";
import {
  AgentRenameButton,
  AgentRenameEditor,
  useAgentRowRename,
  type AgentRowRenameState,
} from "../conversation/rename/AgentRowRename.tsx";
import {
  formatAgentDisplayName,
  formatAgentStatusLabel,
  formatProviderLabel,
} from "./labels.ts";

export interface AgentRowProps {
  readonly locale: Locale;
  readonly agent: AgentSummary;
  readonly isSidebar: boolean;
  readonly depth?: number;
  readonly guides?: readonly TreeGuide[];
  readonly suppressGroupLabel?: boolean;
  readonly referenceNowMs: number;
  readonly isSelected: boolean;
  readonly tabIndex?: number;
  readonly onFocusRow?: () => void;
  readonly onKeyDownRow?: (event: KeyboardEvent<HTMLLIElement>) => void;
  readonly onSelectAgent: (agent: AgentSummary) => void;
  readonly onMarkReadAgent: (agent: AgentSummary) => void;
  readonly onRenameAgent?: (agent: AgentSummary, name: string) => Promise<void>;
}

function getRowActivityText(locale: Locale, agent: AgentSummary): LocalizedText | null {
  if (agent.activity !== null && agent.activity.length > 0) {
    return t(locale, "board.agent_activity", { activity: agent.activity });
  }
  return null;
}

function formatOpenAgentAriaLabel(
  locale: Locale,
  displayName: string,
  roleLabel: string | null,
  groupLabel: string | null,
): LocalizedText {
  const labels = formatTerminalLabelSummary(locale, roleLabel, groupLabel);
  if (labels !== null) {
    return t(locale, "board.open_conversation_with_labels_aria", { name: displayName, labels });
  }
  return t(locale, "board.open_conversation_aria", { name: displayName });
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
  readonly isSidebar: boolean;
  readonly displayName: string;
  readonly guides: readonly TreeGuide[];
  readonly roleLabel: string | null;
  readonly groupLabel: string | null;
}): ReactElement {
  const { locale, agent, isSidebar, displayName, guides, roleLabel, groupLabel } = props;
  const machineReachable = isAgentMachineReachable(agent);

  return (
    <span className="agent-cell agent-cell--name">
      <TreeGuides guides={guides} />
      {isSidebar ? <TerminalFamilyIcon family={agent.provider} /> : null}
      <span className="agent-name-content">
        <span className="agent-name-main">
          {t(locale, "board.agent_name", { name: displayName })}
        </span>
        <TerminalLabelTags
          locale={locale}
          roleLabel={roleLabel}
          groupLabel={groupLabel}
        />
        {agent.machineLabel !== null ? (
          <span
            className={`machine-tag${!machineReachable ? " machine-tag--offline" : ""}`}
            title={!machineReachable ? t(locale, "board.machine_unreachable") : undefined}
          >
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
  readonly displayName: string;
  readonly guides: readonly TreeGuide[];
  readonly roleLabel: string | null;
  readonly groupLabel: string | null;
  readonly referenceNowMs: number;
}): ReactElement {
  const { locale, agent, displayName, guides, roleLabel, groupLabel, referenceNowMs } = props;

  return (
    <>
      <AgentNameCell
        isSidebar={false}
        locale={locale}
        agent={agent}
        displayName={displayName}
        guides={guides}
        roleLabel={roleLabel}
        groupLabel={groupLabel}
      />
      <span className="agent-cell agent-cell--provider">
        {formatProviderLabel(locale, agent.provider)}
      </span>
      <span className="agent-cell agent-cell--status">
        <AgentStatusBadge
          status={agent.status}
          waitingKind={agent.waitingKind}
          label={formatAgentStatusLabel(locale, agent)}
        />
      </span>
      <span className="agent-cell agent-cell--duration">
        {formatStatusDuration(locale, agent.statusSince, referenceNowMs)}
      </span>
      <AgentActivityCell locale={locale} agent={agent} />
    </>
  );
}

function AgentSidebarCells(props: {
  readonly locale: Locale;
  readonly agent: AgentSummary;
  readonly displayName: string;
  readonly guides: readonly TreeGuide[];
  readonly roleLabel: string | null;
  readonly groupLabel: string | null;
  readonly dotKind: ReturnType<typeof resolveAgentDotKind>;
}): ReactElement {
  return (
    <>
      <AgentNameCell
        isSidebar
        locale={props.locale}
        agent={props.agent}
        displayName={props.displayName}
        guides={props.guides}
        roleLabel={props.roleLabel}
        groupLabel={props.groupLabel}
      />
      {props.agent.status === "waiting" ? (
        <span
          className="agent-waiting-mark agent-waiting-mark--badge"
          data-testid={`agent-waiting-mark-${props.agent.id}`}
          aria-hidden="true"
        >
          {t(props.locale, "board.agent_waiting_mark")}
        </span>
      ) : null}
      <span className="agent-cell agent-cell--status">
        {props.dotKind === "unseen" ? (
          <span className="agent-cell--status-spacer" aria-hidden="true" />
        ) : (
          <SidebarStatusDot locale={props.locale} kind={props.dotKind} name={props.displayName} />
        )}
      </span>
    </>
  );
}

function formatAgentRowClassName(isSelected: boolean, isWaiting: boolean): string {
  const base = isSelected ? "agent-row-item agent-row-item--selected" : "agent-row-item";
  return isWaiting ? `${base} agent-row-item--waiting` : base;
}

function AgentRowContent(props: {
  readonly locale: Locale;
  readonly agent: AgentSummary;
  readonly displayName: string;
  readonly isSidebar: boolean;
  readonly guides: readonly TreeGuide[];
  readonly roleLabel: string | null;
  readonly groupLabel: string | null;
  readonly referenceNowMs: number;
  readonly rowTitle: LocalizedText | undefined;
  readonly dotKind: ReturnType<typeof resolveAgentDotKind>;
  readonly canRename: boolean;
  readonly rename: AgentRowRenameState;
  readonly focusAndRun: (element: HTMLElement, action: () => void) => void;
  readonly onSelectAgent: (agent: AgentSummary) => void;
  readonly onMarkReadAgent: (agent: AgentSummary) => void;
}): ReactElement {
  const { locale, agent, displayName, isSidebar, guides, dotKind, rename } = props;
  const { roleLabel, groupLabel } = props;
  const showWaitingStripe = !isSidebar && agent.status === "waiting";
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
          locale={locale} agent={agent} displayName={displayName} guides={guides} dotKind={dotKind}
          draft={rename.draft} saving={rename.saving}
          onChangeDraft={rename.changeDraft} onSubmit={rename.submit} onCancel={rename.cancel} onBlur={rename.blur}
        />
      ) : (
        <button
          type="button" tabIndex={-1} className="agent-row agent-row--actionable"
          data-testid={`agent-open-${agent.id}`} title={props.rowTitle}
          aria-label={formatOpenAgentAriaLabel(locale, displayName, roleLabel, groupLabel)}
          onClick={(e) => { props.focusAndRun(e.currentTarget, () => { props.onSelectAgent(agent); }); }}
        >
          {isSidebar ? (
            <AgentSidebarCells
              locale={locale} agent={agent} displayName={displayName} guides={guides}
              roleLabel={roleLabel} groupLabel={groupLabel} dotKind={dotKind}
            />
          ) : (
            <AgentOverviewCells
              locale={locale} agent={agent} displayName={displayName} guides={guides}
              roleLabel={roleLabel} groupLabel={groupLabel} referenceNowMs={props.referenceNowMs}
            />
          )}
        </button>
      )}
      {isSidebar && dotKind === "unseen" ? (
        <SidebarStatusDot
          locale={locale} kind="unseen" name={displayName}
          onMarkRead={(e) => { e.stopPropagation(); props.focusAndRun(e.currentTarget, () => { props.onMarkReadAgent(agent); }); }}
        />
      ) : null}
    </div>
  );
}

function AgentRowView(props: AgentRowProps): ReactElement {
  const {
    locale, agent, isSidebar, depth = 0, guides = [], suppressGroupLabel = false, referenceNowMs,
    isSelected, tabIndex = -1, onFocusRow, onKeyDownRow, onSelectAgent, onMarkReadAgent, onRenameAgent,
  } = props;
  const displayName = formatAgentDisplayName(locale, agent);
  const statusText = formatAgentStatusLabel(locale, agent);
  const dotKind = resolveAgentDotKind(agent.status);
  const familyText = formatTerminalFamilyLabel(locale, agent.provider);
  const rowLabels = resolveTreeRowLabels(locale, agent.roleLabel, agent.groupLabel, suppressGroupLabel || isSidebar);
  const labelSummary = formatTerminalLabelSummary(locale, rowLabels.roleLabel, rowLabels.groupLabel);
  const rowTitle = isSidebar
    ? formatSidebarRowTitle(locale, familyText, statusText, rowLabels.roleLabel, rowLabels.groupLabel)
    : (labelSummary ?? undefined);
  const rowRef = useRef<HTMLLIElement | null>(null);
  const rename = useAgentRowRename({
    agent,
    isSidebar,
    restoreFocus: () => {
      if (rowRef.current?.contains(document.activeElement) === true) rowRef.current.focus();
    },
    ...(onRenameAgent !== undefined ? { onRenameAgent } : {}),
  });
  const focusAndRun = (element: HTMLElement, action: () => void): void => {
    onFocusRow?.();
    focusEnclosingTreeItem(element);
    action();
  };

  return (
    <li
      ref={rowRef}
      className={formatAgentRowClassName(isSelected, agent.status === "waiting")}
      role="treeitem" aria-level={depth + 1} aria-selected={isSelected}
      aria-label={isSidebar ? formatSidebarRowAriaLabel(locale, displayName, familyText, statusText, rowLabels.roleLabel, rowLabels.groupLabel) : undefined}
      aria-keyshortcuts={isSidebar && dotKind === "unseen" ? "Space" : undefined}
      tabIndex={tabIndex} data-terminal-id={agent.terminalId}
      data-testid={`agent-row-${agent.id}`} data-agent-status={agent.status}
      onFocus={onFocusRow}
      onKeyDown={(e) => {
        if (isSidebar && !rename.editing && e.key === "F2" && onRenameAgent !== undefined && e.target === e.currentTarget) {
          e.preventDefault();
          rename.start();
          return;
        }
        onKeyDownRow?.(e);
      }}
    >
      <AgentRowContent
        locale={locale} agent={agent} displayName={displayName} isSidebar={isSidebar} guides={guides}
        roleLabel={rowLabels.roleLabel} groupLabel={rowLabels.groupLabel}
        referenceNowMs={referenceNowMs} rowTitle={rowTitle} dotKind={dotKind}
        canRename={onRenameAgent !== undefined} rename={rename} focusAndRun={focusAndRun}
        onSelectAgent={onSelectAgent} onMarkReadAgent={onMarkReadAgent}
      />
    </li>
  );
}

export const AgentRow = memo(AgentRowView);
