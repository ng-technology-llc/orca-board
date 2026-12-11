import type { IssueGroupKey } from "@orca-board/contract";
import { t, type Locale, type LocalizedText } from "@orca-board/i18n";

/** Maps one of the five fixed issue progress buckets to its localized heading label. */
export function formatIssueGroupLabel(
  locale: Locale,
  groupKey: IssueGroupKey,
): LocalizedText {
  switch (groupKey) {
    case "waiting_on_owner":
      return t(locale, "board.issues_group_waiting_on_owner");
    case "in_progress":
      return t(locale, "board.issues_group_in_progress");
    case "pr_open":
      return t(locale, "board.issues_group_pr_open");
    case "not_started":
      return t(locale, "board.issues_group_not_started");
    case "recently_closed":
      return t(locale, "board.issues_group_recently_closed");
  }
}

/** Formats the item count badge shown next to an issue group heading. */
export function formatIssueGroupCount(
  locale: Locale,
  count: number,
): LocalizedText {
  return t(locale, "board.issues_group_count", { count });
}

/** Formats a GitHub issue number with its leading hash prefix. */
export function formatIssueNumber(
  locale: Locale,
  issueNumber: number,
): LocalizedText {
  return t(locale, "board.issues_number", { number: issueNumber });
}
