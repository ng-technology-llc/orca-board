import type {
  AgentId,
  AgentSummary,
  PlainTerminalSummary,
  ProjectGroup,
} from "@orca-board/contract";
import { t, type Locale } from "@orca-board/i18n";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
} from "react";
import type { BoardApiErrorCode } from "./shared/api-client.ts";
import { detectInitialLocale, persistLocale, toggleLocale } from "./pairing/locale.ts";
import {
  useClockTickEffect,
  useCodeExchangeEffect,
  useEventStreamEffect,
  useHashCodeListener,
} from "./use-board-effects.ts";
import {
  initBoardSession,
  useExchangeCodeAction,
  useMarkReadAction,
  type BoardSessionOptions,
  type BoardSessionSetup,
  type PendingCodeAttempt,
} from "./use-board-session.ts";
import { useQuestionsController } from "./questions/use-questions.ts";
import { BoardHeader } from "./agents/BoardHeader.tsx";
import {
  BoardAlerts,
  BoardMainView,
  type BoardSelection,
} from "./BoardMainView.tsx";

export interface BoardAppProps extends BoardSessionOptions {
  readonly initialLocale?: Locale;
  readonly now?: () => number;
  readonly tickIntervalMs?: number;
  readonly onReload?: () => void;
}

const DEFAULT_TICK_INTERVAL_MS = 15_000;
const WIDE_VIEWPORT_QUERY = "(min-width: 1024px)";
const RELOAD_GUARD_KEY = "orca-board.version-reload-attempted";

function readIsWideViewport(): boolean {
  if (typeof window === "undefined") return false;
  if (typeof window.matchMedia === "function") {
    return window.matchMedia(WIDE_VIEWPORT_QUERY).matches;
  }
  return window.innerWidth >= 1024;
}

function subscribeWideViewport(onStoreChange: () => void): () => void {
  if (typeof window === "undefined") return () => undefined;
  if (typeof window.matchMedia !== "function") {
    window.addEventListener("resize", onStoreChange);
    return () => { window.removeEventListener("resize", onStoreChange); };
  }
  const mql = window.matchMedia(WIDE_VIEWPORT_QUERY);
  mql.addEventListener("change", onStoreChange);
  return () => { mql.removeEventListener("change", onStoreChange); };
}

function defaultReloadPage(): void {
  if (typeof window === "undefined") return;
  if (window.sessionStorage.getItem(RELOAD_GUARD_KEY) === "1") return;
  window.sessionStorage.setItem(RELOAD_GUARD_KEY, "1");
  window.location.reload();
}

interface BoardRuntimeProps {
  readonly locale: Locale;
  readonly onToggleLocale: () => void;
  readonly session: BoardSessionSetup;
  readonly now: () => number;
  readonly tickIntervalMs: number;
  readonly onReload: () => void;
}

function useBoardEffectsBundle(params: {
  readonly props: BoardRuntimeProps;
  readonly token: string | null;
  readonly pendingAttempt: PendingCodeAttempt | null;
  readonly setPendingAttempt: (next: PendingCodeAttempt | null) => void;
  readonly setNowMs: (ms: number) => void;
  readonly triggerExchange: (code: string) => void;
  readonly onUnauthorized: () => void;
  readonly onVersionMismatch: () => void;
}): void {
  const { props } = params;
  const nextAttemptIdRef = useRef<number>(props.session.initialAttempt !== null ? 2 : 1);
  useHashCodeListener(props.session.locationTarget, (nextCode) => {
    const attemptId = nextAttemptIdRef.current;
    nextAttemptIdRef.current += 1;
    params.setPendingAttempt({ code: nextCode, attemptId });
  });
  useCodeExchangeEffect(params.pendingAttempt, params.triggerExchange);
  useEventStreamEffect({
    token: params.token,
    session: props.session,
    now: props.now,
    onUnauthorized: params.onUnauthorized,
    onVersionMismatch: params.onVersionMismatch,
  });
  useClockTickEffect({
    active: params.token !== null,
    now: props.now,
    tickIntervalMs: props.tickIntervalMs,
    onTick: params.setNowMs,
  });
}

function createSelectionHandlers(params: {
  readonly projects: readonly ProjectGroup[];
  readonly markRead: (agent: AgentSummary) => void;
  readonly refreshQuestions: () => void;
  readonly setSelection: (next: BoardSelection | null) => void;
}) {
  return {
    selectAgent: (agent: AgentSummary): void => {
      params.setSelection({ kind: "agent", agentId: agent.id });
      if (agent.status === "new_reply") params.markRead(agent);
    },
    selectAgentById: (agentId: AgentId): void => {
      params.setSelection({ kind: "agent", agentId });
      for (const group of params.projects) {
        const matched = group.agents.find((a) => a.id === agentId);
        if (matched !== undefined) {
          if (matched.status === "new_reply") params.markRead(matched);
          return;
        }
      }
    },
    selectTerminal: (terminal: PlainTerminalSummary): void => {
      params.setSelection({ kind: "terminal", terminalId: terminal.id });
    },
    openQuestions: (focusAgentId: AgentId | null = null): void => {
      params.setSelection({ kind: "questions", focusAgentId });
      params.refreshQuestions();
    },
  };
}

function useBoardRuntimeState(props: BoardRuntimeProps) {
  const [token, setToken] = useState<string | null>(props.session.initialToken);
  const [pendingAttempt, setPendingAttempt] = useState<PendingCodeAttempt | null>(props.session.initialAttempt);
  const [bannerError, setBannerError] = useState<BoardApiErrorCode | null>(null);
  const [versionMismatch, setVersionMismatch] = useState<boolean>(false);
  const [nowMs, setNowMs] = useState<number>(() => props.now());
  const [selection, setSelection] = useState<BoardSelection | null>(null);
  const snapshot = useSyncExternalStore(
    (listener) => props.session.boardStore.subscribe(listener),
    () => props.session.boardStore.getSnapshot(),
  );
  const handleUnauthorized = (): void => {
    props.session.tokenHolder.set(null);
    props.session.credentialStore.clear();
    props.session.boardStore.clearAll();
    props.session.questionStore.clearAll();
    props.session.queryClient.clear();
    setSelection(null); setToken(null); setBannerError("UNAUTHORIZED");
  };
  const handleVersionMismatch = (): void => {
    setVersionMismatch(true); setBannerError("CONTRACT_VERSION_MISMATCH"); props.onReload();
  };
  const actionParams = {
    session: props.session, onTokenIssued: setToken,
    onCodeSettled: (): void => { setPendingAttempt(null); },
    onUnauthorized: handleUnauthorized, onVersionMismatch: handleVersionMismatch, onError: setBannerError,
  };
  const triggerExchange = useExchangeCodeAction(actionParams);
  const markRead = useMarkReadAction(actionParams);
  const questionsController = useQuestionsController({
    token, questionsSyncTrigger: snapshot.questionsSyncTrigger,
    apiBundle: props.session.apiBundle, questionStore: props.session.questionStore,
    onUnauthorized: handleUnauthorized, onVersionMismatch: handleVersionMismatch,
  });
  useBoardEffectsBundle({
    props, token, pendingAttempt, setPendingAttempt, setNowMs,
    triggerExchange, onUnauthorized: handleUnauthorized, onVersionMismatch: handleVersionMismatch,
  });
  const nav = createSelectionHandlers({
    projects: snapshot.projects, markRead,
    refreshQuestions: questionsController.refresh, setSelection,
  });
  return {
    token, pendingAttempt, bannerError, setBannerError, versionMismatch,
    nowMs, snapshot, selection, setSelection, markRead,
    questionsController, ...nav, handleUnauthorized, handleVersionMismatch,
  };
}

function formatBoardDocumentTitle(locale: Locale, waitingCount: number): string {
  const title = t(locale, "board.page_title");
  return waitingCount > 0
    ? t(locale, "board.page_title_waiting", { count: waitingCount, title })
    : title;
}

function BoardRuntime(props: BoardRuntimeProps): ReactElement {
  const state = useBoardRuntimeState(props);
  const waitingTitleCount = state.token !== null ? state.snapshot.waitingAgentCount : 0;
  useLayoutEffect(() => {
    if (typeof document === "undefined") return;
    document.title = formatBoardDocumentTitle(props.locale, waitingTitleCount);
  }, [props.locale, waitingTitleCount]);
  const isWideViewport = useSyncExternalStore(subscribeWideViewport, readIsWideViewport, () => false);
  const hasDetailOpen = state.token !== null && state.selection !== null;
  const hasSidebar = state.token !== null && state.snapshot.hasSnapshot && (state.snapshot.projects.length > 0 || state.selection !== null);
  const isSidebarHeader = isWideViewport && hasSidebar;
  const isDisconnected = state.snapshot.connectionState === "reconnecting" || state.snapshot.connectionState === "offline";
  const pendingQuestionCount = state.questionsController.snapshot.hasLoaded
    ? state.questionsController.snapshot.totalCount
    : (state.snapshot.hintPendingQuestionCount ?? 0);
  const toggleQuestions = (): void => { if (state.selection?.kind === "questions") state.setSelection(null); else state.openQuestions(null); };
  const headerNode = (
    <BoardHeader
      locale={props.locale} variant={isSidebarHeader ? "sidebar" : "topbar"} isAuthenticated={state.token !== null}
      connectionState={state.snapshot.connectionState}
      totalAgentCount={state.snapshot.totalAgentCount} waitingAgentCount={state.snapshot.waitingAgentCount}
      pendingQuestionCount={pendingQuestionCount} isQuestionsOpen={state.selection?.kind === "questions"}
      onOpenQuestions={toggleQuestions} onToggleLocale={props.onToggleLocale}
    />
  );
  const alertsNode = (
    <BoardAlerts
      locale={props.locale} versionMismatch={state.versionMismatch}
      activeError={state.bannerError ?? state.snapshot.errorCode}
      onDismissError={() => { state.setBannerError(null); props.session.boardStore.setError(null); }}
    />
  );

  return (
    <div className={`board-shell${hasDetailOpen ? " board-shell--detail-open" : ""}${isDisconnected ? " board-shell--offline" : ""}`}>
      {!isSidebarHeader ? headerNode : null}
      {!isSidebarHeader ? alertsNode : null}
      <main className="board-main">
        <BoardMainView
          locale={props.locale} apiBundle={props.session.apiBundle}
          ownerSendClient={props.session.ownerSendClient}
          conversationStreamAdapter={props.session.conversationStreamAdapter}
          terminalScreenStreamAdapter={props.session.terminalScreenStreamAdapter}
          questionsController={state.questionsController}
          isExchanging={state.token === null && state.pendingAttempt !== null}
          isAuthenticated={state.token !== null} versionMismatch={state.versionMismatch}
          isWideViewport={isWideViewport} sidebarHeader={isSidebarHeader ? headerNode : null}
          alertsNode={isSidebarHeader ? alertsNode : null}
          snapshot={state.snapshot} referenceNowMs={state.nowMs + state.snapshot.serverTimeOffsetMs}
          selection={state.selection}
          onSelectAgent={state.selectAgent} onMarkReadAgent={state.markRead}
          onSelectAgentById={state.selectAgentById} onSelectTerminal={state.selectTerminal}
          onOpenQuestions={state.openQuestions} onClearSelection={() => { state.setSelection(null); }}
          onUnauthorized={state.handleUnauthorized} onVersionMismatch={state.handleVersionMismatch}
        />
      </main>
    </div>
  );
}

export function BoardApp(props: BoardAppProps): ReactElement {
  const [locale, setLocale] = useState<Locale>(() => props.initialLocale ?? detectInitialLocale());
  const [session] = useState<BoardSessionSetup>(() => initBoardSession(props));

  useEffect(() => {
    if (typeof document === "undefined") return;
    document.documentElement.lang = locale;
  }, [locale]);

  const handleToggleLocale = (): void => {
    setLocale((prev) => {
      const next = toggleLocale(prev);
      persistLocale(next);
      return next;
    });
  };

  return (
    <QueryClientProvider client={session.queryClient}>
      <BoardRuntime
        locale={locale} onToggleLocale={handleToggleLocale} session={session}
        now={props.now ?? Date.now} tickIntervalMs={props.tickIntervalMs ?? DEFAULT_TICK_INTERVAL_MS}
        onReload={props.onReload ?? defaultReloadPage}
      />
    </QueryClientProvider>
  );
}
