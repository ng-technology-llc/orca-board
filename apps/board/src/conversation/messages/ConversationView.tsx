import type { AgentId, AgentSummary, ConversationSessionId } from "@orca-board/contract";
import { t, type Locale } from "@orca-board/i18n";
import { useCallback, useState, type ReactElement } from "react";
import type { BoardApiClientBundle } from "../../shared/api-client.ts";
import type { ConversationStreamAdapter } from "../session/conversation-stream.ts";
import {
  formatAgentStatusLabel,
  formatBoardApiError,
  formatFallbackReasonLabel,
  formatProviderLabel,
} from "../../agents/labels.ts";
import type { OwnerSendClient } from "../composer/owner-send-client.ts";
import { useConversation } from "../session/use-conversation.ts";
import { ConversationMessageList } from "./ConversationMessageList.tsx";
import { InterruptControl } from "../session/InterruptControl.tsx";
import { MessageComposer } from "../composer/MessageComposer.tsx";
import { SessionSelector } from "../session/SessionSelector.tsx";
import { AgentStatusBadge, TerminalLabelTags } from "../../shared/TerminalTreeParts.tsx";
import { TerminalScreenView } from "../../terminals/TerminalScreenView.tsx";
import type { TerminalScreenStreamAdapter } from "../../terminals/terminal-screen-stream.ts";
import { ConversationQuestions } from "../../questions/ConversationQuestions.tsx";
import type { QuestionsController } from "../../questions/use-questions.ts";

export interface ConversationViewProps {
  readonly locale: Locale;
  readonly apiBundle: BoardApiClientBundle;
  readonly ownerSendClient: OwnerSendClient;
  readonly conversationStreamAdapter: ConversationStreamAdapter;
  readonly terminalScreenStreamAdapter?: TerminalScreenStreamAdapter;
  readonly questionsController: QuestionsController;
  readonly referenceNowMs: number;
  readonly agentId: AgentId;
  readonly agent: AgentSummary | null;
  readonly onBack: () => void;
  readonly onOpenQuestions?: (agentId: AgentId) => void;
  readonly onUnauthorized: () => void;
  readonly onVersionMismatch: () => void;
}

function ConversationTitleMeta(props: {
  readonly locale: Locale;
  readonly agent: AgentSummary | null;
  readonly agentId: AgentId;
}): ReactElement {
  const { locale, agent, agentId } = props;
  return (
    <div className="conversation-title-group">
      <h2 className="detail-title">{t(locale, "board.agent_name", { name: agent?.name ?? agentId })}</h2>
      {agent !== null ? (
        <>
          <TerminalLabelTags
            locale={locale}
            roleLabel={agent.roleLabel}
            groupLabel={agent.groupLabel}
            full
          />
          <span className="conversation-provider-meta">{formatProviderLabel(locale, agent.provider)}</span>
          <AgentStatusBadge
            status={agent.status}
            waitingKind={agent.waitingKind}
            label={formatAgentStatusLabel(locale, agent)}
          />
        </>
      ) : null}
    </div>
  );
}

function ConversationHeaderBar(props: {
  readonly locale: Locale;
  readonly apiBundle: BoardApiClientBundle;
  readonly agentId: AgentId;
  readonly agent: AgentSummary | null;
  readonly sessionSwitchBus: EventTarget;
  readonly sessionsOpen: boolean;
  readonly manualTerminalMode: boolean;
  readonly onBack: () => void;
  readonly onToggleSessions: () => void;
  readonly onToggleTerminalMode: () => void;
  readonly onUnauthorized: () => void;
  readonly onVersionMismatch: () => void;
}): ReactElement {
  const { locale, agent, agentId } = props;
  return (
    <header className="detail-header conversation-header">
      <div className="detail-header-left">
        <button type="button" className="detail-back-button" data-testid="detail-back-button" onClick={props.onBack}>
          {t(locale, "board.back_to_list")}
        </button>
        <ConversationTitleMeta locale={locale} agent={agent} agentId={agentId} />
      </div>
      <div className="detail-header-right">
        <button
          type="button"
          className={`secondary-button${props.sessionsOpen ? " secondary-button--active" : ""}`}
          data-testid="sessions-toggle-button"
          aria-expanded={props.sessionsOpen}
          onClick={props.onToggleSessions}
        >
          {t(locale, "conversation.previous_sessions")}
        </button>
        {agent !== null ? (
          <button type="button" className="secondary-button" data-testid="toggle-terminal-screen-button" onClick={props.onToggleTerminalMode}>
            {props.manualTerminalMode ? t(locale, "conversation.back_to_chat") : t(locale, "conversation.view_terminal_screen")}
          </button>
        ) : null}
        <InterruptControl
          locale={locale} apiBundle={props.apiBundle} agent={agent} sessionSwitchBus={props.sessionSwitchBus}
          onUnauthorized={props.onUnauthorized} onVersionMismatch={props.onVersionMismatch}
        />
      </div>
    </header>
  );
}

function ConversationStatusBanners(props: {
  readonly locale: Locale;
  readonly agentExited: boolean;
  readonly viewingPrevious: boolean;
  readonly errorCode: ReturnType<typeof useConversation>["snapshot"]["errorCode"];
  readonly onBackToCurrent: () => void;
}): ReactElement {
  return (
    <>
      {props.viewingPrevious ? (
        <div className="detail-notice detail-notice--info previous-session-banner" data-testid="previous-session-banner">
          <span>{t(props.locale, "conversation.viewing_previous_banner")}</span>
          <button type="button" className="secondary-button" data-testid="back-to-current-session-button" onClick={props.onBackToCurrent}>
            {t(props.locale, "conversation.back_to_current_session")}
          </button>
        </div>
      ) : null}
      {props.agentExited ? (
        <div className="detail-notice detail-notice--warning" role="status">
          {t(props.locale, "conversation.agent_exited_notice")}
        </div>
      ) : null}
      {props.errorCode !== null ? (
        <div className="detail-notice detail-notice--error" data-testid="conversation-error" role="alert">
          {formatBoardApiError(props.locale, props.errorCode)}
        </div>
      ) : null}
    </>
  );
}

function ConversationStageBody(props: {
  readonly locale: Locale;
  readonly apiBundle: BoardApiClientBundle;
  readonly terminalScreenStreamAdapter: TerminalScreenStreamAdapter | undefined;
  readonly agentId: AgentId;
  readonly agent: AgentSummary | null;
  readonly conv: ReturnType<typeof useConversation>;
  readonly onSelectSession: ReturnType<typeof useConversation>["selectSession"];
  readonly manualTerminalMode: boolean;
  readonly scrollNonce: number;
  readonly onOpenTerminal: () => void;
  readonly onUnauthorized: () => void;
  readonly onVersionMismatch: () => void;
}): ReactElement {
  const { locale, apiBundle, agentId, agent, conv, manualTerminalMode } = props;
  const isFallbackMode = conv.snapshot.mode === "terminal_fallback";
  const fallbackTerminalId = conv.snapshot.fallbackTerminalId ?? agent?.terminalId ?? null;
  const fallbackNotice =
    isFallbackMode && conv.snapshot.fallbackReason !== null
      ? formatFallbackReasonLabel(locale, conv.snapshot.fallbackReason)
      : null;

  if ((manualTerminalMode || isFallbackMode) && fallbackTerminalId !== null) {
    return (
      <TerminalScreenView
        locale={locale}
        apiBundle={apiBundle}
        {...(props.terminalScreenStreamAdapter !== undefined
          ? { terminalScreenStreamAdapter: props.terminalScreenStreamAdapter }
          : {})}
        terminalId={fallbackTerminalId}
        titleText={t(locale, "board.agent_name", { name: agent?.name ?? agentId })}
        noticeBanner={fallbackNotice}
        exited={agent === null}
        embedded
        onUnauthorized={props.onUnauthorized}
        onVersionMismatch={props.onVersionMismatch}
      />
    );
  }
  return (
    <ConversationMessageList
      key={conv.viewingSessionId ?? "current"}
      locale={locale}
      apiBundle={apiBundle}
      agentId={agentId}
      snapshot={conv.snapshot}
      forceScrollBottomNonce={props.scrollNonce}
      onLoadOlder={conv.loadOlder}
      onOpenSession={props.onSelectSession}
      onOpenTerminalFallback={props.onOpenTerminal}
      onUnauthorized={props.onUnauthorized}
      onVersionMismatch={props.onVersionMismatch}
    />
  );
}

function useSessionSwitch(
  onSelect: (sessionId: ConversationSessionId | null) => void,
): { readonly sessionSwitchBus: EventTarget; readonly selectSession: typeof onSelect } {
  const [sessionSwitchBus] = useState<EventTarget>(() => new EventTarget());
  const selectSession = useCallback(
    (sessionId: ConversationSessionId | null): void => {
      sessionSwitchBus.dispatchEvent(new Event("switch"));
      onSelect(sessionId);
    },
    [sessionSwitchBus, onSelect],
  );
  return { sessionSwitchBus, selectSession };
}

export function ConversationView(props: ConversationViewProps): ReactElement {
  const { locale, apiBundle, agentId, agent, onUnauthorized, onVersionMismatch } = props;
  const [manualTerminalMode, setManualTerminalMode] = useState<boolean>(false);
  const [scrollNonce, setScrollNonce] = useState<number>(0);
  const conv = useConversation({
    agentId,
    apiBundle,
    conversationStreamAdapter: props.conversationStreamAdapter,
    onUnauthorized,
    onVersionMismatch,
  });
  const { sessionSwitchBus, selectSession } = useSessionSwitch(conv.selectSession);
  const openTerminal = (): void => { setManualTerminalMode(true); };
  const backToCurrent = (): void => { selectSession(null); };
  const openQuestions = props.onOpenQuestions;
  const openQuestionsForAgent = openQuestions !== undefined ? (): void => { openQuestions(agentId); } : undefined;

  return (
    <section className="conversation-view" data-testid="conversation-view">
      <ConversationHeaderBar
        locale={locale} apiBundle={apiBundle} agentId={agentId} agent={agent}
        sessionSwitchBus={sessionSwitchBus} sessionsOpen={conv.sessionsOpen} manualTerminalMode={manualTerminalMode}
        onBack={props.onBack} onToggleSessions={conv.toggleSessions}
        onToggleTerminalMode={() => { setManualTerminalMode((prev) => !prev); }}
        onUnauthorized={onUnauthorized} onVersionMismatch={onVersionMismatch}
      />
      {conv.sessionsOpen ? (
        <SessionSelector
          locale={locale} sessions={conv.sessions} activeSessionId={conv.viewingSessionId ?? conv.snapshot.sessionId}
          loading={conv.sessionsLoading} errorCode={conv.sessionsError} onSelectSession={selectSession}
        />
      ) : null}
      <ConversationStatusBanners
        locale={locale} agentExited={agent === null} viewingPrevious={conv.viewingSessionId !== null}
        errorCode={conv.snapshot.errorCode} onBackToCurrent={backToCurrent}
      />
      <ConversationStageBody
        locale={locale} apiBundle={apiBundle} terminalScreenStreamAdapter={props.terminalScreenStreamAdapter}
        agentId={agentId} agent={agent} conv={conv} onSelectSession={selectSession}
        manualTerminalMode={manualTerminalMode} scrollNonce={scrollNonce} onOpenTerminal={openTerminal}
        onUnauthorized={onUnauthorized} onVersionMismatch={onVersionMismatch}
      />
      <ConversationQuestions
        locale={locale} agentId={agentId} controller={props.questionsController} referenceNowMs={props.referenceNowMs}
      />
      <MessageComposer
        locale={locale} apiBundle={apiBundle} ownerSendClient={props.ownerSendClient} agent={agent}
        viewingPreviousSession={conv.viewingSessionId !== null}
        onBackToCurrentSession={backToCurrent} onOpenTerminalFallback={openTerminal}
        {...(openQuestionsForAgent !== undefined ? { onOpenQuestions: openQuestionsForAgent } : {})}
        onMessageSent={(output, sentText) => {
          conv.recordSentMessage(output, sentText);
          setScrollNonce((n) => n + 1);
        }}
        onUnauthorized={onUnauthorized} onVersionMismatch={onVersionMismatch}
      />
    </section>
  );
}
