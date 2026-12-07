import type { AgentId, AgentSummary } from "@orca-board/contract";
import { t, type Locale, type LocalizedText } from "@orca-board/i18n";
import type { ReactElement } from "react";
import { getErrorMessageKey, type BoardApiErrorCode } from "../api-client.ts";
import type { BoardStoreSnapshot } from "../board-store.ts";
import { ProjectSection } from "./ProjectSection.tsx";

export interface BoardAlertsProps {
  readonly locale: Locale;
  readonly versionMismatch: boolean;
  readonly activeError: BoardApiErrorCode | null;
  readonly onDismissError: () => void;
}

export function BoardAlerts(props: BoardAlertsProps): ReactElement | null {
  if (props.versionMismatch) {
    return (
      <div className="alert-banner alert-banner--warning" role="alert">
        <span>{t(props.locale, "board.version_mismatch_banner")}</span>
      </div>
    );
  }
  if (props.activeError === null) {
    return null;
  }
  return (
    <div
      className="alert-banner alert-banner--error"
      role="alert"
      data-testid="error-banner"
    >
      <span>{t(props.locale, getErrorMessageKey(props.activeError))}</span>
      <button
        type="button"
        className="alert-dismiss-button"
        onClick={props.onDismissError}
      >
        {t(props.locale, "board.error_banner_dismiss")}
      </button>
    </div>
  );
}

function StateCard(props: {
  readonly testId: string;
  readonly title?: LocalizedText;
  readonly body: LocalizedText;
  readonly commandHint?: LocalizedText;
}): ReactElement {
  return (
    <section className="state-card" data-testid={props.testId}>
      {props.title !== undefined ? (
        <h2 className="state-card-title">{props.title}</h2>
      ) : null}
      <p className="state-card-body">{props.body}</p>
      {props.commandHint !== undefined ? (
        <code className="command-snippet">{props.commandHint}</code>
      ) : null}
    </section>
  );
}

export interface BoardMainViewProps {
  readonly locale: Locale;
  readonly isExchanging: boolean;
  readonly isAuthenticated: boolean;
  readonly versionMismatch: boolean;
  readonly snapshot: BoardStoreSnapshot;
  readonly referenceNowMs: number;
  readonly markingAgentIds: ReadonlySet<AgentId>;
  readonly onMarkRead: (agent: AgentSummary) => void;
}

export function BoardMainView(props: BoardMainViewProps): ReactElement {
  if (props.isExchanging) {
    return (
      <StateCard
        testId="auth-exchanging"
        title={t(props.locale, "board.auth_exchanging_title")}
        body={t(props.locale, "board.auth_exchanging_body")}
      />
    );
  }
  if (!props.isAuthenticated) {
    return (
      <StateCard
        testId="auth-required"
        title={t(props.locale, "board.auth_required_title")}
        body={t(props.locale, "board.auth_required_body")}
        commandHint={t(props.locale, "board.auth_command_hint")}
      />
    );
  }
  if (!props.snapshot.hasSnapshot && !props.versionMismatch) {
    return (
      <StateCard
        testId="board-loading"
        body={t(props.locale, "board.loading_agents")}
      />
    );
  }
  if (props.snapshot.projects.length === 0) {
    return (
      <StateCard
        testId="board-empty"
        title={t(props.locale, "board.empty_title")}
        body={t(props.locale, "board.empty_body")}
      />
    );
  }
  return (
    <div className="project-grid" data-testid="project-list">
      {props.snapshot.projects.map((group) => (
        <ProjectSection
          key={group.id}
          locale={props.locale}
          group={group}
          referenceNowMs={props.referenceNowMs}
          markingAgentIds={props.markingAgentIds}
          onMarkRead={props.onMarkRead}
        />
      ))}
    </div>
  );
}
