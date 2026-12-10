import type { PlainTerminalSummary } from "@orca-board/contract";
import { t, type Locale, type LocalizedText } from "@orca-board/i18n";
import { memo, type KeyboardEvent, type ReactElement } from "react";
import {
  focusEnclosingTreeItem,
  formatSidebarRowAriaLabel,
  formatSidebarRowTitle,
  formatTerminalLabelSummary,
  SidebarStatusDot,
  TerminalLabelTags,
  TreeGuides,
  type TreeGuide,
} from "../shared/TerminalTreeParts.tsx";

export interface PlainTerminalRowProps {
  readonly locale: Locale;
  readonly terminal: PlainTerminalSummary;
  readonly isSidebar: boolean;
  readonly depth?: number;
  readonly guides?: readonly TreeGuide[];
  readonly inCollapsedRootGroup?: boolean;
  readonly selected: boolean;
  readonly tabIndex?: number;
  readonly onFocusRow?: () => void;
  readonly onKeyDownRow?: (event: KeyboardEvent<HTMLLIElement>) => void;
  readonly onSelect: (terminal: PlainTerminalSummary) => void;
}

function formatOpenTerminalAriaLabel(
  locale: Locale,
  terminal: PlainTerminalSummary,
): LocalizedText {
  const labels = formatTerminalLabelSummary(locale, terminal.roleLabel, terminal.groupLabel);
  if (labels !== null) {
    return t(locale, "board.open_terminal_with_labels_aria", { name: terminal.name, labels });
  }
  return t(locale, "board.open_terminal_aria", { name: terminal.name });
}

function PlainTerminalMain(props: {
  readonly locale: Locale;
  readonly terminal: PlainTerminalSummary;
  readonly guides: readonly TreeGuide[];
}): ReactElement {
  const { locale, terminal, guides } = props;
  return (
    <span className="plain-terminal-main">
      <TreeGuides guides={guides} />
      <span className="plain-terminal-content">
        <span className="plain-terminal-name">
          {t(locale, "board.plain_terminal_name", { name: terminal.name })}
        </span>
        <TerminalLabelTags
          locale={locale}
          roleLabel={terminal.roleLabel}
          groupLabel={terminal.groupLabel}
        />
        {terminal.command !== null ? (
          <code className="plain-terminal-command">
            {t(locale, "board.plain_terminal_command", { command: terminal.command })}
          </code>
        ) : null}
        {terminal.machineLabel !== null ? (
          <span
            className={`machine-tag${terminal.machineReachable === false ? " machine-tag--offline" : ""}`}
            title={terminal.machineReachable === false ? t(locale, "board.machine_unreachable") : undefined}
          >
            {t(locale, "board.machine_label", { label: terminal.machineLabel })}
          </span>
        ) : null}
        {terminal.machineReachable === false ? (
          <span className="machine-unreachable-tag">
            {t(locale, "board.machine_unreachable")}
          </span>
        ) : null}
      </span>
    </span>
  );
}

function PlainTerminalOverviewMeta(props: {
  readonly titleText: LocalizedText | null;
  readonly readonlyText: LocalizedText;
}): ReactElement {
  return (
    <span className="plain-terminal-meta">
      {props.titleText !== null ? (
        <span className="plain-terminal-title" title={props.titleText}>
          {props.titleText}
        </span>
      ) : null}
      <span className="plain-terminal-readonly">{props.readonlyText}</span>
    </span>
  );
}

function PlainTerminalRowView(props: PlainTerminalRowProps): ReactElement {
  const {
    locale, terminal, isSidebar, depth = 0, guides = [], inCollapsedRootGroup = false,
    selected, tabIndex = -1, onFocusRow, onKeyDownRow, onSelect,
  } = props;
  const titleText =
    terminal.title !== null && terminal.title.length > 0
      ? t(locale, "board.plain_terminal_title", { title: terminal.title })
      : null;
  const readonlyText = t(locale, "board.plain_terminal_readonly");
  const labelSummary = formatTerminalLabelSummary(locale, terminal.roleLabel, terminal.groupLabel);
  const rowTitle = isSidebar
    ? formatSidebarRowTitle(locale, readonlyText, terminal.roleLabel, terminal.groupLabel)
    : (labelSummary ?? undefined);

  return (
    <li
      className={`plain-terminal-item${inCollapsedRootGroup ? " plain-terminal-item--root-collapsed" : ""}${selected ? " plain-terminal-item--selected" : ""}`}
      role="treeitem"
      aria-level={depth + 1}
      aria-selected={selected}
      aria-label={isSidebar ? formatSidebarRowAriaLabel(locale, terminal.name, readonlyText, terminal.roleLabel, terminal.groupLabel) : undefined}
      tabIndex={tabIndex}
      data-terminal-id={terminal.id}
      data-testid={`plain-terminal-row-${terminal.id}`}
      onFocus={onFocusRow}
      onKeyDown={onKeyDownRow}
    >
      <div className="agent-row-container" title={isSidebar ? rowTitle : undefined}>
        <button
          type="button"
          tabIndex={-1}
          className={`plain-terminal-row${selected && !isSidebar ? " plain-terminal-row--selected" : ""}`}
          title={rowTitle}
          aria-label={formatOpenTerminalAriaLabel(locale, terminal)}
          onClick={(event) => {
            onFocusRow?.();
            focusEnclosingTreeItem(event.currentTarget);
            onSelect(terminal);
          }}
        >
          <PlainTerminalMain locale={locale} terminal={terminal} guides={guides} />
          {isSidebar ? (
            <span className="agent-cell agent-cell--status">
              <SidebarStatusDot locale={locale} kind="seen" name={terminal.name} />
            </span>
          ) : (
            <PlainTerminalOverviewMeta titleText={titleText} readonlyText={readonlyText} />
          )}
        </button>
      </div>
    </li>
  );
}

export const PlainTerminalRow = memo(PlainTerminalRowView);
