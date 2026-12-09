import type {
  PlainTerminalSummary,
  TerminalId,
} from "@orca-board/contract";
import { t, type Locale } from "@orca-board/i18n";
import { memo, useState, type ReactElement } from "react";

export interface PlainTerminalsSectionProps {
  readonly locale: Locale;
  readonly projectId: string;
  readonly terminals: readonly PlainTerminalSummary[];
  readonly selectedTerminalId: TerminalId | null;
  readonly onSelectTerminal: (terminal: PlainTerminalSummary) => void;
}

function PlainTerminalRow(props: {
  readonly locale: Locale;
  readonly terminal: PlainTerminalSummary;
  readonly selected: boolean;
  readonly onSelect: (terminal: PlainTerminalSummary) => void;
}): ReactElement {
  const { locale, terminal, selected, onSelect } = props;
  const titleText =
    terminal.title !== null && terminal.title.length > 0
      ? t(locale, "board.plain_terminal_title", { title: terminal.title })
      : null;

  return (
    <li
      className="plain-terminal-item"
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
        <span className="plain-terminal-main">
          <span className="plain-terminal-name">
            {t(locale, "board.plain_terminal_name", { name: terminal.name })}
          </span>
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

function PlainTerminalsSectionView(
  props: PlainTerminalsSectionProps,
): ReactElement | null {
  const [expanded, setExpanded] = useState<boolean>(false);
  if (props.terminals.length === 0) return null;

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
            count: props.terminals.length,
          })}
        </span>
      </button>

      {expanded ? (
        <ul className="plain-terminal-list">
          {props.terminals.map((terminal) => (
            <PlainTerminalRow
              key={terminal.id}
              locale={props.locale}
              terminal={terminal}
              selected={props.selectedTerminalId === terminal.id}
              onSelect={props.onSelectTerminal}
            />
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export const PlainTerminalsSection = memo(PlainTerminalsSectionView);
