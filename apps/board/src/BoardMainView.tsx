import type {
  AgentId,
  AgentSummary,
  PlainTerminalSummary,
  ProjectGroup,
  TerminalId,
} from "@orca-board/contract";
import { t, type Locale, type LocalizedText } from "@orca-board/i18n";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from "react";
import type { BoardApiClientBundle, BoardApiErrorCode } from "./shared/api-client.ts";
import type { BoardStoreSnapshot } from "./agents/board-store.ts";
import type { ConversationStreamAdapter } from "./conversation/session/conversation-stream.ts";
import type { TerminalScreenStreamAdapter } from "./terminals/terminal-screen-stream.ts";
import { formatBoardApiError } from "./agents/labels.ts";
import type { OwnerSendClient } from "./conversation/composer/owner-send-client.ts";
import type { QuestionsController } from "./questions/use-questions.ts";
import { ConversationView } from "./conversation/messages/ConversationView.tsx";
import { ProjectSection } from "./agents/ProjectSection.tsx";
import { buildTerminalTree } from "./agents/terminal-tree.ts";
import { QuestionInboxView } from "./questions/QuestionInboxView.tsx";
import { PlainTerminalDetailView } from "./terminals/TerminalScreenView.tsx";

export type BoardSelection =
  | { readonly kind: "agent"; readonly agentId: AgentId }
  | { readonly kind: "terminal"; readonly terminalId: TerminalId }
  | { readonly kind: "questions"; readonly focusAgentId: AgentId | null };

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
        <span className="alert-banner-message">{t(props.locale, "board.version_mismatch_banner")}</span>
      </div>
    );
  }
  if (props.activeError === null) return null;
  return (
    <div className="alert-banner alert-banner--error" role="alert" data-testid="error-banner">
      <span className="alert-banner-message">{formatBoardApiError(props.locale, props.activeError)}</span>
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
  readonly quiet?: boolean;
}): ReactElement {
  return (
    <section className={`state-card${props.quiet === true ? " state-card--quiet" : ""}`} data-testid={props.testId}>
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
  readonly terminalScreenStreamAdapter: TerminalScreenStreamAdapter;
  readonly questionsController: QuestionsController;
  readonly isExchanging: boolean;
  readonly isAuthenticated: boolean;
  readonly versionMismatch: boolean;
  readonly isWideViewport: boolean;
  readonly sidebarHeader: ReactElement | null;
  readonly alertsNode?: ReactElement | null;
  readonly snapshot: BoardStoreSnapshot;
  readonly referenceNowMs: number;
  readonly selection: BoardSelection | null;
  readonly onSelectAgent: (agent: AgentSummary) => void;
  readonly onMarkReadAgent: (agent: AgentSummary) => void;
  readonly onSelectAgentById: (agentId: AgentId) => void;
  readonly onSelectTerminal: (terminal: PlainTerminalSummary) => void;
  readonly onOpenQuestions: (focusAgentId?: AgentId | null) => void;
  readonly onClearSelection: () => void;
  readonly onUnauthorized: () => void;
  readonly onVersionMismatch: () => void;
}

function PendingQuestionsBar(props: {
  readonly locale: Locale;
  readonly pendingQuestions: number;
  readonly onOpenQuestions: () => void;
}): ReactElement | null {
  if (props.pendingQuestions <= 0) return null;
  return (
    <div className="pending-questions-bar" data-testid="pending-questions-bar" role="status">
      <span className="pending-questions-bar-text">
        {t(props.locale, "questions.banner_pending_summary", { count: props.pendingQuestions })}
      </span>
      <button type="button" className="primary-button" data-testid="pending-questions-bar-button" onClick={props.onOpenQuestions}>
        {t(props.locale, "questions.go_answer_button")}
      </button>
    </div>
  );
}

function toggleIdInSet(prev: ReadonlySet<string>, toggleId: string): ReadonlySet<string> {
  const next = new Set(prev);
  if (next.has(toggleId)) next.delete(toggleId);
  else next.add(toggleId);
  return next;
}

interface BoardProjectListProps extends BoardMainViewProps {
  readonly isSidebar: boolean;
  readonly expandedToggleIds: ReadonlySet<string>;
  readonly onTogglePlainGroup: (toggleId: string) => void;
}

function BoardProjectList(props: BoardProjectListProps): ReactElement {
  const selectedAgentId = props.selection?.kind === "agent" ? props.selection.agentId : null;
  const selectedTerminalId = props.selection?.kind === "terminal" ? props.selection.terminalId : null;
  const sections = useMemo(
    () => buildTerminalTree(props.snapshot.projects),
    [props.snapshot.projects],
  );

  return (
    <div className="project-list-stack">
      {!props.isSidebar && props.selection === null ? (
        <PendingQuestionsBar
          locale={props.locale}
          pendingQuestions={props.questionsController.snapshot.totalCount}
          onOpenQuestions={() => { props.onOpenQuestions(null); }}
        />
      ) : null}
      <div className="project-grid" data-testid={props.isSidebar ? "sidebar-project-list" : "project-list"}>
        {sections.map((section) => (
          <ProjectSection
            key={section.project.id} locale={props.locale} section={section}
            isSidebar={props.isSidebar}
            expandedToggleIds={props.expandedToggleIds}
            referenceNowMs={props.referenceNowMs}
            selectedAgentId={selectedAgentId} selectedTerminalId={selectedTerminalId}
            onTogglePlainGroup={props.onTogglePlainGroup}
            onSelectAgent={props.onSelectAgent} onMarkReadAgent={props.onMarkReadAgent}
            onSelectTerminal={props.onSelectTerminal}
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
        terminalScreenStreamAdapter={main.terminalScreenStreamAdapter}
        questionsController={main.questionsController} referenceNowMs={main.referenceNowMs}
        agentId={selection.agentId} agent={findAgentInProjects(main.snapshot.projects, selection.agentId)}
        onBack={main.onClearSelection} onOpenQuestions={(agentId) => { main.onOpenQuestions(agentId); }}
        onUnauthorized={main.onUnauthorized} onVersionMismatch={main.onVersionMismatch}
      />
    );
  }
  return (
    <PlainTerminalDetailView
      key={selection.terminalId} locale={main.locale} apiBundle={main.apiBundle}
      terminalScreenStreamAdapter={main.terminalScreenStreamAdapter}
      terminalId={selection.terminalId} terminal={findTerminalInProjects(main.snapshot.projects, selection.terminalId)}
      onBack={main.onClearSelection} onUnauthorized={main.onUnauthorized} onVersionMismatch={main.onVersionMismatch}
    />
  );
}

function renderNonWorkspaceView(props: BoardMainViewProps): ReactElement | null {
  if (props.isExchanging) {
    return <StateCard testId="auth-exchanging" title={t(props.locale, "board.auth_exchanging_title")} body={t(props.locale, "board.auth_exchanging_body")} />;
  }
  if (!props.isAuthenticated) {
    return <StateCard testId="auth-required" title={t(props.locale, "board.auth_required_title")} body={t(props.locale, "board.auth_required_body")} commandHint={t(props.locale, "board.auth_command_hint")} />;
  }
  if (!props.snapshot.hasSnapshot && !props.versionMismatch) {
    return <StateCard testId="board-loading" body={t(props.locale, "board.loading_agents")} quiet />;
  }
  if (props.snapshot.projects.length === 0 && props.selection === null) {
    return (
      <div className="project-list-stack">
        <PendingQuestionsBar
          locale={props.locale}
          pendingQuestions={props.questionsController.snapshot.totalCount}
          onOpenQuestions={() => { props.onOpenQuestions(null); }}
        />
        <StateCard testId="board-empty" title={t(props.locale, "board.empty_title")} body={t(props.locale, "board.empty_body")} quiet />
      </div>
    );
  }
  return null;
}

export function BoardMainView(props: BoardMainViewProps): ReactElement {
  const [expandedToggleIds, setExpandedToggleIds] = useState<ReadonlySet<string>>(() => new Set());
  const sidebarRef = useRef<HTMLElement>(null);
  const pendingSidebarFocusRef = useRef(false);

  const togglePlainGroup = useCallback((toggleId: string): void => {
    setExpandedToggleIds((prev) => toggleIdInSet(prev, toggleId));
  }, []);

  useEffect(() => {
    if (props.selection === null) {
      pendingSidebarFocusRef.current = false;
      return;
    }
    if (!pendingSidebarFocusRef.current) return;
    pendingSidebarFocusRef.current = false;
    if (document.activeElement !== null && document.activeElement !== document.body) return;
    const selectedRow = sidebarRef.current?.querySelector('[role="treeitem"][aria-selected="true"]');
    if (selectedRow instanceof HTMLElement) selectedRow.focus();
  }, [props.selection]);

  const nonWorkspace = renderNonWorkspaceView(props);
  if (nonWorkspace !== null) return nonWorkspace;

  const handleSelectAgent = (agent: AgentSummary): void => {
    if (props.selection === null) pendingSidebarFocusRef.current = true;
    props.onSelectAgent(agent);
  };
  const handleSelectTerminal = (terminal: PlainTerminalSummary): void => {
    if (props.selection === null) pendingSidebarFocusRef.current = true;
    props.onSelectTerminal(terminal);
  };
  const sharedListProps = {
    ...props, expandedToggleIds, onTogglePlainGroup: togglePlainGroup,
    onSelectAgent: handleSelectAgent, onSelectTerminal: handleSelectTerminal,
  };

  if (!props.isWideViewport && props.selection === null) {
    return <BoardProjectList {...sharedListProps} isSidebar={false} />;
  }
  return (
    <div className="board-workspace" data-testid="board-workspace">
      <aside ref={sidebarRef} className="board-sidebar">
        {props.sidebarHeader}
        <BoardProjectList {...sharedListProps} isSidebar />
      </aside>
      <div className="board-detail-stage">
        {props.alertsNode ?? null}
        {props.selection === null
          ? <BoardProjectList {...sharedListProps} isSidebar={false} />
          : <BoardDetailStage main={props} selection={props.selection} />}
      </div>
    </div>
  );
}
