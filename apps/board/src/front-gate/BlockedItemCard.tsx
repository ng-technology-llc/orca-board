import type {
  FrontGateBlockId,
  FrontGateBlockedItem,
  FrontGateFinding,
  FrontGateFingerprint,
} from "@orca-board/contract";
import { t, type Locale } from "@orca-board/i18n";
import { useState, type ReactElement } from "react";
import { formatStatusDuration } from "../shared/duration.ts";
import {
  formatBlockedStatusLabel,
  formatFindingCategoryLabel,
  formatFrontGateChannelLabel,
  hasSecretFinding,
  isBlockedItemApprovable,
} from "./front-gate-labels.ts";

export interface BlockedItemCardProps {
  readonly locale: Locale;
  readonly item: FrontGateBlockedItem;
  readonly projectName: string | null;
  readonly referenceNowMs: number;
  readonly isApproving: boolean;
  readonly onApprove: (
    blockId: FrontGateBlockId,
    expectedFingerprint: FrontGateFingerprint,
  ) => void;
}

function FindingRow(props: {
  readonly locale: Locale;
  readonly finding: FrontGateFinding;
}): ReactElement {
  const { locale, finding } = props;
  const toneClass = finding.allowable
    ? "blocked-finding-category--warning"
    : "blocked-finding-category--danger";
  return (
    <li className="blocked-finding-row">
      <span className={`blocked-finding-category ${toneClass}`}>
        {formatFindingCategoryLabel(locale, finding.category)}
      </span>
      <code className="blocked-finding-location">
        {t(locale, "blocked.finding_location", { location: finding.location })}
      </code>
      {!finding.allowable ? (
        <span className="blocked-finding-non-approvable">
          {t(locale, "blocked.finding_cannot_approve_tag")}
        </span>
      ) : null}
    </li>
  );
}

function ApproveConfirmPanel(props: {
  readonly locale: Locale;
  readonly item: FrontGateBlockedItem;
  readonly isApproving: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}): ReactElement {
  const { locale, item, isApproving } = props;
  const shortFp = item.contentFingerprint.slice(0, 12);

  return (
    <div
      className="blocked-confirm-panel"
      role="alertdialog"
      data-testid={`blocked-approve-confirm-panel-${item.id}`}
    >
      <strong className="blocked-confirm-title">{t(locale, "blocked.approve_confirm_title")}</strong>
      <p className="blocked-confirm-scope">
        {t(locale, "blocked.approve_confirm_scope", { fingerprint: shortFp })}
      </p>
      <p className="blocked-confirm-intro">{t(locale, "blocked.approve_confirm_findings_intro")}</p>
      <ul className="blocked-confirm-findings" data-testid={`blocked-approve-confirm-findings-${item.id}`}>
        {item.findings.map((finding, idx) => (
          <FindingRow key={`${finding.category}:${finding.location}:${String(idx)}`} locale={locale} finding={finding} />
        ))}
      </ul>
      <div className="blocked-confirm-actions">
        <button type="button" className="secondary-button" data-testid={`blocked-approve-cancel-${item.id}`} disabled={isApproving} onClick={props.onCancel}>
          {t(locale, "blocked.approve_cancel_button")}
        </button>
        <button type="button" className="danger-solid-button" data-testid={`blocked-approve-confirm-${item.id}`} disabled={isApproving} onClick={props.onConfirm}>
          {isApproving ? t(locale, "blocked.approving_button") : t(locale, "blocked.approve_confirm_button")}
        </button>
      </div>
    </div>
  );
}

function BlockedCardHeader(props: {
  readonly locale: Locale;
  readonly item: FrontGateBlockedItem;
  readonly projectName: string | null;
  readonly approvable: boolean;
  readonly referenceNowMs: number;
}): ReactElement {
  const { locale, item, projectName, approvable, referenceNowMs } = props;
  const shortFp = item.contentFingerprint.slice(0, 12);
  const resolvedProject =
    projectName !== null
      ? t(locale, "blocked.project_label", { project: projectName })
      : item.projectId !== null
        ? t(locale, "blocked.project_label", { project: item.projectId })
        : t(locale, "blocked.project_unassigned");

  return (
    <header className="blocked-card-header">
      <div className="blocked-card-badges">
        <span className={`blocked-status-badge blocked-status-badge--${item.status}`}>
          {formatBlockedStatusLabel(locale, item.status)}
        </span>
        <span className="blocked-channel-badge">{formatFrontGateChannelLabel(locale, item.channel)}</span>
        {item.status === "pending" && !approvable ? (
          <span className="blocked-non-approvable-badge">{t(locale, "blocked.non_approvable_badge")}</span>
        ) : null}
      </div>
      <div className="blocked-card-meta">
        <span className="blocked-meta-actor" data-testid={`blocked-actor-${item.id}`}>
          {t(locale, "blocked.actor_label", { actor: item.actorLabel })}
        </span>
        <span className="blocked-meta-project">{resolvedProject}</span>
        <span className="blocked-meta-target" data-testid={`blocked-target-${item.id}`}>
          {t(locale, "blocked.target_label", { target: item.targetSummary })}
        </span>
        <span className="blocked-meta-time">{formatStatusDuration(locale, item.createdAt, referenceNowMs)}</span>
        <code className="blocked-meta-fingerprint">
          {t(locale, "blocked.fingerprint_label", { fingerprint: shortFp })}
        </code>
      </div>
    </header>
  );
}

function BlockedCardFooter(props: {
  readonly locale: Locale;
  readonly item: FrontGateBlockedItem;
  readonly isApproving: boolean;
  readonly confirming: boolean;
  readonly onStartConfirm: () => void;
  readonly onCancelConfirm: () => void;
  readonly onConfirm: () => void;
}): ReactElement {
  const { locale, item, isApproving, confirming } = props;
  if (item.status === "approved" || item.status === "consumed") {
    return (
      <p className="blocked-status-note" data-testid={`blocked-status-note-${item.id}`}>
        {item.status === "approved" ? t(locale, "blocked.approved_waiting_retry_note") : t(locale, "blocked.consumed_note")}
      </p>
    );
  }
  if (!isBlockedItemApprovable(item)) {
    return (
      <div className="blocked-non-approvable-notice" data-testid={`blocked-non-approvable-notice-${item.id}`}>
        {hasSecretFinding(item) ? t(locale, "blocked.secret_cannot_approve_notice") : t(locale, "blocked.policy_cannot_approve_notice")}
      </div>
    );
  }
  if (confirming) {
    return (
      <ApproveConfirmPanel
        locale={locale} item={item} isApproving={isApproving}
        onCancel={props.onCancelConfirm} onConfirm={props.onConfirm}
      />
    );
  }
  return (
    <div className="blocked-approve-row">
      <button type="button" className="danger-outline-button" data-testid={`blocked-approve-open-${item.id}`} disabled={isApproving} onClick={props.onStartConfirm}>
        {t(locale, "blocked.approve_button")}
      </button>
    </div>
  );
}

export function BlockedItemCard(props: BlockedItemCardProps): ReactElement {
  const { locale, item, projectName, referenceNowMs, isApproving, onApprove } = props;
  const [confirming, setConfirming] = useState<boolean>(false);
  const approvable = isBlockedItemApprovable(item);

  return (
    <article
      className={`blocked-card${!approvable && item.status === "pending" ? " blocked-card--non-approvable" : ""}`}
      data-testid={`blocked-card-${item.id}`}
      data-blocked-status={item.status}
    >
      <BlockedCardHeader
        locale={locale} item={item} projectName={projectName}
        approvable={approvable} referenceNowMs={referenceNowMs}
      />
      <div className="blocked-findings-section">
        <h4 className="blocked-findings-heading">{t(locale, "blocked.findings_heading")}</h4>
        <ul className="blocked-findings-list" data-testid={`blocked-findings-${item.id}`}>
          {item.findings.map((finding, idx) => (
            <FindingRow key={`${finding.category}:${finding.location}:${String(idx)}`} locale={locale} finding={finding} />
          ))}
        </ul>
      </div>
      <BlockedCardFooter
        locale={locale} item={item} isApproving={isApproving} confirming={confirming}
        onStartConfirm={() => { setConfirming(true); }}
        onCancelConfirm={() => { setConfirming(false); }}
        onConfirm={() => { onApprove(item.id, item.contentFingerprint); }}
      />
    </article>
  );
}
