import type {
  AgentId,
  AgentSummary,
  PlainTerminalSummary,
  ProjectGroup,
  TerminalId,
} from "@orca-board/contract";
import { t, type Locale, type LocalizedText } from "@orca-board/i18n";
import type { ReactElement } from "react";
import type { BoardApiClientBundle, BoardApiErrorCode } from "./shared/api-client.ts";
import type { BoardStoreSnapshot } from "./agents/board-store.ts";
import type { ConversationStreamAdapter } from "./conversation/session/conversation-stream.ts";
import { formatBoardApiError } from "./agents/labels.ts";
import type { OwnerSendClient } from "./conversation/composer/owner-send-client.ts";
import type { FrontGateController } from "./front-gate/use-front-gate.ts";
import type { QuestionsController } from "./questions/use-questions.ts";
import { BlockedListView } from "./front-gate/BlockedListView.tsx";
import { ConversationView } from "./conversation/messages/ConversationView.tsx";
import { ProjectSection } from "./agents/ProjectSection.tsx";
import { QuestionInboxView } from "./questions/QuestionInboxView.tsx";
import { PlainTerminalDetailView } from "./terminals/TerminalScreenView.tsx";

export type BoardSelection =
  | { readonly kind: "agent"; readonly agentId: AgentId }
  | { readonly kind: "terminal"; readonly terminalId: TerminalId }
  | { readonly kind: "questions"; readonly focusAgentId: AgentId | null }
  | { readonly kind: "blocked" };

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
  if (props.activeError === null) return null;
  return (
    <div className="alert-banner alert-banner--error" role="alert" data-testid="error-banner">
      <span>{formatBoardApiError(props.locale, props.activeError)}</span>
      <button type="button" className="alert-dismiss-button" onClick={props.onDismissError}>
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
      {props.title !== undefined ? <h2 className="state-card-title">{props.title}</h2> : null}
      <p className="state-card-body">{props.body}</p>
      {props.commandHint !== undefined ? <code className="command-snippet">{props.commandHint}</code> : null}
    </section>
  );
}

function findAgentInProjects(projects: readonly ProjectGroup[], agentId: AgentId): AgentSummary | null {
  for (const group of projects) {
    for (const agent of group.agents) if (agent.id === agentId) return agent;
  }
  return null;
}

function findTerminalInProjects(projects: readonly ProjectGroup[], terminalId: TerminalId): PlainTerminalSummary | null {
  for (const group of projects) {
    for (const terminal of group.terminals ?? []) if (terminal.id === terminalId) return terminal;
  }
  return null;
}

export interface BoardMainViewProps {
  readonly locale: Locale;
  readonly apiBundle: BoardApiClientBundle;
  readonly ownerSendClient: OwnerSendClient;
  readonly conversationStreamAdapter: ConversationStreamAdapter;
  readonly questionsController: QuestionsController;
  readonly frontGateController: FrontGateController;
  readonly isExchanging: boolean;
  readonly isAuthenticated: boolean;
  readonly versionMismatch: boolean;
  readonly snapshot: BoardStoreSnapshot;
  readonly referenceNowMs: number;
  readonly markingAgentIds: ReadonlySet<AgentId>;
  readonly selection: BoardSelection | null;
  readonly onMarkRead: (agent: AgentSummary) => void;
  readonly onSelectAgent: (agent: AgentSummary) => void;
  readonly onSelectAgentById: (agentId: AgentId) => void;
  readonly onSelectTerminal: (terminal: PlainTerminalSummary) => void;
  readonly onOpenQuestions: (focusAgentId?: AgentId | null) => void;
  readonly onOpenBlocked: () => void;
  readonly onClearSelection: () => void;
  readonly onUnauthorized: () => void;
  readonly onVersionMismatch: () => void;
}

function PendingSummaryBars(props: {
  readonly locale: Locale;
  readonly pendingQuestions: number;
  readonly pendingBlocked: number;
  readonly onOpenQuestions: () => void;
  readonly onOpenBlocked: () => void;
}): ReactElement {
  return (
    <>
      {props.pendingBlocked > 0 ? (
        <div className="pending-blocked-bar" data-testid="pending-blocked-bar" role="status">
          <span className="pending-blocked-bar-text">
            {t(props.locale, "blocked.banner_pending_summary", { count: props.pendingBlocked })}
          </span>
          <button type="button" className="danger-solid-button" data-testid="pending-blocked-bar-button" onClick={props.onOpenBlocked}>
            {t(props.locale, "blocked.go_view_button")}
          </button>
        </div>
      ) : null}
      {props.pendingQuestions > 0 ? (
        <div className="pending-questions-bar" data-testid="pending-questions-bar" role="status">
          <span className="pending-questions-bar-text">
            {t(props.locale, "questions.banner_pending_summary", { count: props.pendingQuestions })}
          </span>
          <button type="button" className="primary-button" data-testid="pending-questions-bar-button" onClick={props.onOpenQuestions}>
            {t(props.locale, "questions.go_answer_button")}
          </button>
        </div>
      ) : null}
    </>
  );
}

function BoardProjectList(props: BoardMainViewProps): ReactElement {
  const selectedAgentId = props.selection?.kind === "agent" ? props.selection.agentId : null;
  const selectedTerminalId = props.selection?.kind === "terminal" ? props.selection.terminalId : null;

  return (
    <div className="project-list-stack">
      {props.selection === null ? (
        <PendingSummaryBars
          locale={props.locale}
          pendingQuestions={props.questionsController.snapshot.totalCount}
          pendingBlocked={props.frontGateController.snapshot.pendingCount}
          onOpenQuestions={() => { props.onOpenQuestions(null); }}
          onOpenBlocked={props.onOpenBlocked}
        />
      ) : null}
      <div className="project-grid" data-testid="project-list">
        {props.snapshot.projects.map((group) => (
          <ProjectSection
            key={group.id} locale={props.locale} group={group}
            referenceNowMs={props.referenceNowMs} markingAgentIds={props.markingAgentIds}
            selectedAgentId={selectedAgentId} selectedTerminalId={selectedTerminalId}
            onMarkRead={props.onMarkRead} onSelectAgent={props.onSelectAgent} onSelectTerminal={props.onSelectTerminal}
          />
        ))}
      </div>
    </div>
  );
}

function BoardDetailStage(props: {
  readonly main: BoardMainViewProps;
  readonly selection: BoardSelection;
}): ReactElement {
  const { main, selection } = props;
  if (selection.kind === "blocked") {
    return (
      <BlockedListView
        locale={main.locale} controller={main.frontGateController}
        projects={main.snapshot.projects} referenceNowMs={main.referenceNowMs} onBack={main.onClearSelection}
      />
    );
  }
  if (selection.kind === "questions") {
    return (
      <QuestionInboxView
        locale={main.locale} controller={main.questionsController}
        referenceNowMs={main.referenceNowMs} focusAgentId={selection.focusAgentId}
        onBack={main.onClearSelection} onOpenAgentConversation={main.onSelectAgentById}
      />
    );
  }
  if (selection.kind === "agent") {
    return (
      <ConversationView
        key={selection.agentId} locale={main.locale} apiBundle={main.apiBundle}
        ownerSendClient={main.ownerSendClient} conversationStreamAdapter={main.conversationStreamAdapter}
        agentId={selection.agentId} agent={findAgentInProjects(main.snapshot.projects, selection.agentId)}
        onBack={main.onClearSelection} onOpenQuestions={(agentId) => { main.onOpenQuestions(agentId); }}
        onUnauthorized={main.onUnauthorized} onVersionMismatch={main.onVersionMismatch}
      />
    );
  }
  return (
    <PlainTerminalDetailView
      key={selection.terminalId} locale={main.locale} apiBundle={main.apiBundle}
      terminalId={selection.terminalId} terminal={findTerminalInProjects(main.snapshot.projects, selection.terminalId)}
      onBack={main.onClearSelection} onUnauthorized={main.onUnauthorized} onVersionMismatch={main.onVersionMismatch}
    />
  );
}

export function BoardMainView(props: BoardMainViewProps): ReactElement {
  if (props.isExchanging) {
    return <StateCard testId="auth-exchanging" title={t(props.locale, "board.auth_exchanging_title")} body={t(props.locale, "board.auth_exchanging_body")} />;
  }
  if (!props.isAuthenticated) {
    return <StateCard testId="auth-required" title={t(props.locale, "board.auth_required_title")} body={t(props.locale, "board.auth_required_body")} commandHint={t(props.locale, "board.auth_command_hint")} />;
  }
  if (!props.snapshot.hasSnapshot && !props.versionMismatch) {
    return <StateCard testId="board-loading" body={t(props.locale, "board.loading_agents")} />;
  }
  if (props.snapshot.projects.length === 0 && props.selection === null) {
    return (
      <div className="project-list-stack">
        <PendingSummaryBars
          locale={props.locale}
          pendingQuestions={props.questionsController.snapshot.totalCount}
          pendingBlocked={props.frontGateController.snapshot.pendingCount}
          onOpenQuestions={() => { props.onOpenQuestions(null); }}
          onOpenBlocked={props.onOpenBlocked}
        />
        <StateCard testId="board-empty" title={t(props.locale, "board.empty_title")} body={t(props.locale, "board.empty_body")} />
      </div>
    );
  }
  if (props.selection === null) return <BoardProjectList {...props} />;
  return (
    <div className="board-workspace" data-testid="board-workspace">
      <aside className="board-sidebar"><BoardProjectList {...props} /></aside>
      <div className="board-detail-stage"><BoardDetailStage main={props} selection={props.selection} /></div>
    </div>
  );
}
