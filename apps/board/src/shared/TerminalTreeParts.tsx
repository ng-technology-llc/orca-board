import { t, type Locale } from "@orca-board/i18n";
import type { ReactElement } from "react";

export type TreeGuide = "pipe" | "tee" | "elbow" | "blank";

export interface TreeGuidesProps {
  readonly guides: readonly TreeGuide[];
}

export function TreeGuides(props: TreeGuidesProps): ReactElement | null {
  if (props.guides.length === 0) return null;
  return (
    <span className="tree-guides" aria-hidden="true">
      {props.guides.map((guide, index) => (
        <span
          // Tree guide slots are strictly positional per depth level.
          key={`slot-${String(index)}-${guide}`}
          className={`tree-guide tree-guide--${guide}`}
        />
      ))}
    </span>
  );
}

export interface TerminalLabelTagsProps {
  readonly locale: Locale;
  readonly roleLabel: string | null;
  readonly groupLabel: string | null;
}

export function TerminalLabelTags(
  props: TerminalLabelTagsProps,
): ReactElement | null {
  const { locale, roleLabel, groupLabel } = props;
  if (roleLabel === null && groupLabel === null) return null;

  return (
    <>
      {roleLabel !== null ? (
        <span
          className="terminal-label-tag terminal-label-tag--role"
          data-label-key="role"
          title={t(locale, "board.terminal_role_aria", { value: roleLabel })}
          aria-label={t(locale, "board.terminal_role_aria", { value: roleLabel })}
        >
          {t(locale, "board.terminal_role_tag", { value: roleLabel })}
        </span>
      ) : null}
      {groupLabel !== null ? (
        <span
          className="terminal-label-tag terminal-label-tag--group"
          data-label-key="group"
          title={t(locale, "board.terminal_group_aria", { value: groupLabel })}
          aria-label={t(locale, "board.terminal_group_aria", { value: groupLabel })}
        >
          {t(locale, "board.terminal_group_tag", { value: groupLabel })}
        </span>
      ) : null}
    </>
  );
}
