import { t, type Locale, type LocalizedText } from "@orca-board/i18n";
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
          key={`slot-${String(index)}-${guide}`}
          className={`tree-guide tree-guide--${guide}`}
        />
      ))}
    </span>
  );
}

export function focusEnclosingTreeItem(element: HTMLElement): void {
  const treeItem = element.closest('[role="treeitem"]');
  if (treeItem instanceof HTMLElement) {
    treeItem.focus();
  }
}

export function formatTerminalLabelSummary(
  locale: Locale,
  roleLabel: string | null,
  groupLabel: string | null,
): LocalizedText | null {
  if (roleLabel !== null && groupLabel !== null) {
    return t(locale, "board.terminal_role_group_aria", { role: roleLabel, group: groupLabel });
  }
  if (roleLabel !== null) {
    return t(locale, "board.terminal_role_aria", { value: roleLabel });
  }
  if (groupLabel !== null) {
    return t(locale, "board.terminal_group_aria", { value: groupLabel });
  }
  return null;
}

export interface TerminalLabelTagsProps {
  readonly locale: Locale;
  readonly roleLabel: string | null;
  readonly groupLabel: string | null;
  readonly full?: boolean;
}

export function TerminalLabelTags(
  props: TerminalLabelTagsProps,
): ReactElement | null {
  const { locale, roleLabel, groupLabel, full = false } = props;
  if (roleLabel === null && groupLabel === null) return null;
  const fullClass = full ? " terminal-label-tag--full" : "";

  return (
    <>
      {roleLabel !== null ? (
        <span
          className={`terminal-label-tag terminal-label-tag--role${fullClass}`}
          data-label-key="role"
          title={t(locale, "board.terminal_role_aria", { value: roleLabel })}
          aria-label={t(locale, "board.terminal_role_aria", { value: roleLabel })}
        >
          {full
            ? t(locale, "board.terminal_role_aria", { value: roleLabel })
            : t(locale, "board.terminal_role_tag", { value: roleLabel })}
        </span>
      ) : null}
      {groupLabel !== null ? (
        <span
          className={`terminal-label-tag terminal-label-tag--group${fullClass}`}
          data-label-key="group"
          title={t(locale, "board.terminal_group_aria", { value: groupLabel })}
          aria-label={t(locale, "board.terminal_group_aria", { value: groupLabel })}
        >
          {full
            ? t(locale, "board.terminal_group_aria", { value: groupLabel })
            : t(locale, "board.terminal_group_tag", { value: groupLabel })}
        </span>
      ) : null}
    </>
  );
}
