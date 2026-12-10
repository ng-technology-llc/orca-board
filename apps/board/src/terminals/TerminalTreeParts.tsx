import type { AgentStatus, WaitingKind } from "@orca-board/contract";
import { t, type Locale, type LocalizedText } from "@orca-board/i18n";
import type { MouseEvent, ReactElement } from "react";

export type TreeGuide = "pipe" | "tee" | "elbow" | "blank";
export type SidebarStatusDotKind = "waiting" | "working" | "unseen" | "seen";
export type KnownTeamRoleKey =
  | "liaison"
  | "dispatcher"
  | "lead"
  | "worker"
  | "reviewer"
  | "verifier";

const TEAM_ROLE_MESSAGE_KEYS: Readonly<
  Record<
    KnownTeamRoleKey,
    | "board.team_role_liaison"
    | "board.team_role_dispatcher"
    | "board.team_role_lead"
    | "board.team_role_worker"
    | "board.team_role_reviewer"
    | "board.team_role_verifier"
  >
> = {
  liaison: "board.team_role_liaison",
  dispatcher: "board.team_role_dispatcher",
  lead: "board.team_role_lead",
  worker: "board.team_role_worker",
  reviewer: "board.team_role_reviewer",
  verifier: "board.team_role_verifier",
};

export function parseKnownTeamRole(roleLabel: string | null): KnownTeamRoleKey | null {
  if (roleLabel === null) return null;
  if (
    roleLabel === "liaison" ||
    roleLabel === "dispatcher" ||
    roleLabel === "lead" ||
    roleLabel === "reviewer" ||
    roleLabel === "verifier"
  ) {
    return roleLabel;
  }
  if (roleLabel === "worker" || roleLabel.startsWith("worker.")) {
    return "worker";
  }
  return null;
}

export function resolveTreeRowLabels(
  locale: Locale,
  roleLabel: string | null,
  groupLabel: string | null,
  suppressGroupLabel: boolean,
): {
  readonly roleLabel: string | null;
  readonly groupLabel: string | null;
} {
  const known = parseKnownTeamRole(roleLabel);
  const displayRole = known !== null ? t(locale, TEAM_ROLE_MESSAGE_KEYS[known]) : roleLabel;
  const displayGroup = suppressGroupLabel ? null : groupLabel;
  return { roleLabel: displayRole, groupLabel: displayGroup };
}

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

export function resolveAgentDotKind(status: AgentStatus): SidebarStatusDotKind {
  switch (status) {
    case "waiting":
    case "error":
      return "waiting";
    case "working":
      return "working";
    case "new_reply":
      return "unseen";
    case "idle":
    case "unreported":
      return "seen";
  }
}

export function formatSidebarRowAriaLabel(
  locale: Locale,
  name: string,
  statusText: LocalizedText,
  roleLabel: string | null,
  groupLabel: string | null,
): LocalizedText {
  const labels = formatTerminalLabelSummary(locale, roleLabel, groupLabel);
  if (labels !== null) {
    return t(locale, "board.sidebar_row_with_labels_aria", { name, status: statusText, labels });
  }
  return t(locale, "board.sidebar_row_aria", { name, status: statusText });
}

export function formatSidebarRowTitle(
  locale: Locale,
  statusText: LocalizedText,
  roleLabel: string | null,
  groupLabel: string | null,
): LocalizedText {
  const labels = formatTerminalLabelSummary(locale, roleLabel, groupLabel);
  if (labels !== null) {
    return t(locale, "board.sidebar_title_with_labels", { status: statusText, labels });
  }
  return statusText;
}

function SidebarStatusDotIcon(props: {
  readonly kind: SidebarStatusDotKind;
}): ReactElement {
  return (
    <svg className="status-dot-icon" viewBox="0 0 12 12" aria-hidden="true">
      {props.kind === "waiting" ? (
        <path
          d="M6 1.2L11.2 10.4H0.8L6 1.2ZM5.25 4.2V7.3H6.75V4.2H5.25ZM5.25 8.1V9.5H6.75V8.1H5.25Z"
          fill="currentColor"
          fillRule="evenodd"
        />
      ) : props.kind === "working" ? (
        <path
          d="M6 1.75A4.25 4.25 0 1 1 1.75 6"
          fill="none"
          stroke="currentColor"
          strokeWidth={1.75}
          strokeLinecap="round"
        />
      ) : props.kind === "unseen" ? (
        <circle cx="6" cy="6" r="4.25" fill="currentColor" />
      ) : (
        <circle cx="6" cy="6" r="4" fill="none" stroke="currentColor" strokeWidth={1.5} />
      )}
    </svg>
  );
}

export interface SidebarStatusDotProps {
  readonly locale: Locale;
  readonly kind: SidebarStatusDotKind;
  readonly name: string;
  readonly onMarkRead?: ((event: MouseEvent<HTMLButtonElement>) => void) | undefined;
}

export function SidebarStatusDot(props: SidebarStatusDotProps): ReactElement {
  if (props.kind === "unseen" && props.onMarkRead !== undefined) {
    return (
      <button
        type="button"
        tabIndex={-1}
        className="status-dot status-dot--unseen status-dot--button status-dot--overlay"
        data-status-dot="unseen"
        aria-label={t(props.locale, "board.mark_read_dot_aria", { name: props.name })}
        title={t(props.locale, "board.mark_read_dot_title")}
        onClick={props.onMarkRead}
      >
        <SidebarStatusDotIcon kind="unseen" />
      </button>
    );
  }
  return (
    <span className={`status-dot status-dot--${props.kind}`} data-status-dot={props.kind} aria-hidden="true">
      <SidebarStatusDotIcon kind={props.kind} />
    </span>
  );
}

export interface AgentStatusBadgeProps {
  readonly status: AgentStatus;
  readonly waitingKind: WaitingKind | null;
  readonly label: LocalizedText;
}

/** Status text paired with the same 12px geometric icon used in the sidebar. */
export function AgentStatusBadge(props: AgentStatusBadgeProps): ReactElement {
  const { status, waitingKind, label } = props;
  const dotKind = resolveAgentDotKind(status);
  const statusClass =
    status === "waiting" && waitingKind !== null
      ? `status-badge--waiting status-badge--waiting-${waitingKind}`
      : `status-badge--${status}`;
  return (
    <span className={`status-badge ${statusClass}`}>
      <SidebarStatusDotIcon kind={dotKind} />
      <span>{label}</span>
    </span>
  );
}
