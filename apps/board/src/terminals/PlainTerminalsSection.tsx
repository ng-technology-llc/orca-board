import type {
  PlainTerminalSummary,
  TerminalId,
} from "@orca-board/contract";
import { t, type Locale } from "@orca-board/i18n";
import { memo, useState, type ReactElement } from "react";
import {
  TerminalLabelTags,
  TreeGuides,
  type TreeGuide,
} from "../shared/TerminalTreeParts.tsx";

export interface PlainTerminalTreeRow {
  readonly terminal: PlainTerminalSummary;
  readonly depth: number;
  readonly guides: readonly TreeGuide[];
}

export interface PlainTerminalRowProps {
  readonly locale: Locale;
  readonly terminal: PlainTerminalSummary;
  readonly depth?: number;
  readonly guides?: readonly TreeGuide[];
  readonly selected: boolean;
  readonly onSelect: (terminal: PlainTerminalSummary) => void;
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
        <span className="machine-tag">
          {t(locale, "board.machine_label", { label: terminal.machineLabel })}
        </span>
      ) : null}
      {terminal.machineReachable === false ? (
        <span className="machine-unreachable-tag">
          {t(locale, "board.machine_unreachable")}
        </span>
      ) : null}
    </span>
  );
}

export function PlainTerminalRow(props: PlainTerminalRowProps): ReactElement {
  const { locale, terminal, depth = 0, guides = [], selected, onSelect } = props;
  const titleText =
    terminal.title !== null && terminal.title.length > 0
      ? t(locale, "board.plain_terminal_title", { title: terminal.title })
      : null;

  return (
    <li
      className="plain-terminal-item"
      role="treeitem"
      aria-level={depth + 1}
      data-terminal-id={terminal.id}
      data-testid={`plain-terminal-row-${terminal.id}`}
    >
      <button
        type="button"
        className={`plain-terminal-row${selected ? " plain-terminal-row--selected" : ""}`}
        aria-label={t(locale, "board.open_terminal_aria", { name: terminal.name })}
        onClick={() => {
          onSelect(terminal);
        }}
      >
        <PlainTerminalMain locale={locale} terminal={terminal} guides={guides} />
        <span className="plain-terminal-meta">
          {titleText !== null ? (
            <span className="plain-terminal-title" title={titleText}>
              {titleText}
            </span>
          ) : null}
          <span className="plain-terminal-readonly">
            {t(locale, "board.plain_terminal_readonly")}
          </span>
        </span>
      </button>
    </li>
  );
}

export interface PlainTerminalsSectionProps {
  readonly locale: Locale;
  readonly projectId: string;
  readonly rows: readonly PlainTerminalTreeRow[];
  readonly totalCount: number;
  readonly selectedTerminalId: TerminalId | null;
  readonly onSelectTerminal: (terminal: PlainTerminalSummary) => void;
}

function PlainTerminalsSectionView(
  props: PlainTerminalsSectionProps,
): ReactElement | null {
  const [expanded, setExpanded] = useState<boolean>(false);
  if (props.rows.length === 0) return null;

  return (
    <div
      className="plain-terminals-section"
      data-testid={`plain-terminals-${props.projectId}`}
    >
      <button
        type="button"
        className="plain-terminals-toggle"
        aria-expanded={expanded}
        data-testid={`plain-terminals-toggle-${props.projectId}`}
        onClick={() => {
          setExpanded((prev) => !prev);
        }}
      >
        <span
          className={`disclosure-chevron${expanded ? " disclosure-chevron--open" : ""}`}
          aria-hidden="true"
        />
        <span>
          {t(props.locale, "board.plain_terminals_toggle", {
            count: props.totalCount,
          })}
        </span>
      </button>

      {expanded ? (
        <ul className="plain-terminal-list" role="tree">
          {props.rows.map((row) => (
            <PlainTerminalRow
              key={row.terminal.id}
              locale={props.locale}
              terminal={row.terminal}
              depth={row.depth}
              guides={row.guides}
              selected={props.selectedTerminalId === row.terminal.id}
              onSelect={props.onSelectTerminal}
            />
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export const PlainTerminalsSection = memo(PlainTerminalsSectionView);
