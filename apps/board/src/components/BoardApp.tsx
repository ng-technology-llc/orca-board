import { t, type Locale } from "@orca-board/i18n";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactElement,
} from "react";
import type { BoardApiErrorCode } from "../api-client.ts";
import { detectInitialLocale, persistLocale, toggleLocale } from "../locale.ts";
import {
  useClockTickEffect,
  useCodeExchangeEffect,
  useEventStreamEffect,
  useHashCodeListener,
} from "../use-board-effects.ts";
import {
  initBoardSession,
  useExchangeCodeAction,
  useMarkReadAction,
  type BoardSessionOptions,
  type BoardSessionSetup,
  type PendingCodeAttempt,
} from "../use-board-session.ts";
import { BoardHeader } from "./BoardHeader.tsx";
import { BoardAlerts, BoardMainView } from "./BoardMainView.tsx";

export interface BoardAppProps extends BoardSessionOptions {
  readonly initialLocale?: Locale;
  readonly now?: () => number;
  readonly tickIntervalMs?: number;
  readonly onReload?: () => void;
}

const DEFAULT_TICK_INTERVAL_MS = 15_000;
const RELOAD_GUARD_KEY = "orca-board.version-reload-attempted";

function defaultReloadPage(): void {
  if (typeof window === "undefined") {
    return;
  }
  const alreadyTried = window.sessionStorage.getItem(RELOAD_GUARD_KEY);
  if (alreadyTried === "1") {
    return;
  }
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

function useBoardRuntimeState(props: BoardRuntimeProps) {
  const [token, setToken] = useState<string | null>(props.session.initialToken);
  const [pendingAttempt, setPendingAttempt] =
    useState<PendingCodeAttempt | null>(props.session.initialAttempt);
  const nextAttemptIdRef = useRef<number>(
    props.session.initialAttempt !== null ? 2 : 1,
  );
  const [bannerError, setBannerError] = useState<BoardApiErrorCode | null>(null);
  const [versionMismatch, setVersionMismatch] = useState<boolean>(false);
  const [nowMs, setNowMs] = useState<number>(() => props.now());
  const snapshot = useSyncExternalStore(
    (listener) => props.session.boardStore.subscribe(listener),
    () => props.session.boardStore.getSnapshot(),
  );

  const handleUnauthorized = (): void => {
    props.session.tokenHolder.set(null);
    props.session.credentialStore.clear();
    props.session.boardStore.clearAll();
    setToken(null);
    setBannerError("UNAUTHORIZED");
  };

  const handleVersionMismatch = (): void => {
    setVersionMismatch(true);
    setBannerError("CONTRACT_VERSION_MISMATCH");
    props.onReload();
  };

  const actionParams = {
    session: props.session,
    onTokenIssued: setToken,
    onCodeSettled: (): void => {
      setPendingAttempt(null);
    },
    onUnauthorized: handleUnauthorized,
    onVersionMismatch: handleVersionMismatch,
    onError: setBannerError,
  };
  const triggerExchange = useExchangeCodeAction(actionParams);
  const { markRead, markingIds } = useMarkReadAction(actionParams);

  useHashCodeListener(props.session.locationTarget, (nextCode) => {
    const attemptId = nextAttemptIdRef.current;
    nextAttemptIdRef.current += 1;
    setPendingAttempt({ code: nextCode, attemptId });
  });
  useCodeExchangeEffect(pendingAttempt, triggerExchange);
  useEventStreamEffect({
    token,
    session: props.session,
    now: props.now,
    onUnauthorized: handleUnauthorized,
    onVersionMismatch: handleVersionMismatch,
  });
  useClockTickEffect({
    active: token !== null,
    now: props.now,
    tickIntervalMs: props.tickIntervalMs,
    onTick: setNowMs,
  });

  return { token, pendingAttempt, bannerError, setBannerError, versionMismatch, nowMs, snapshot, markRead, markingIds };
}

function BoardRuntime(props: BoardRuntimeProps): ReactElement {
  const state = useBoardRuntimeState(props);
  return (
    <div className="board-shell">
      <BoardHeader
        locale={props.locale}
        isAuthenticated={state.token !== null}
        connectionState={state.snapshot.connectionState}
        totalAgentCount={state.snapshot.totalAgentCount}
        waitingAgentCount={state.snapshot.waitingAgentCount}
        onToggleLocale={props.onToggleLocale}
      />
      <BoardAlerts
        locale={props.locale}
        versionMismatch={state.versionMismatch}
        activeError={state.bannerError ?? state.snapshot.errorCode}
        onDismissError={() => {
          state.setBannerError(null);
          props.session.boardStore.setError(null);
        }}
      />
      <main className="board-main">
        <BoardMainView
          locale={props.locale}
          isExchanging={state.token === null && state.pendingAttempt !== null}
          isAuthenticated={state.token !== null}
          versionMismatch={state.versionMismatch}
          snapshot={state.snapshot}
          referenceNowMs={state.nowMs + state.snapshot.serverTimeOffsetMs}
          markingAgentIds={state.markingIds}
          onMarkRead={state.markRead}
        />
      </main>
    </div>
  );
}

export function BoardApp(props: BoardAppProps): ReactElement {
  const [locale, setLocale] = useState<Locale>(
    () => props.initialLocale ?? detectInitialLocale(),
  );
  const [session] = useState<BoardSessionSetup>(() => initBoardSession(props));

  useEffect(() => {
    if (typeof document === "undefined") {
      return;
    }
    document.documentElement.lang = locale;
    document.title = t(locale, "board.page_title");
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
        locale={locale}
        onToggleLocale={handleToggleLocale}
        session={session}
        now={props.now ?? Date.now}
        tickIntervalMs={props.tickIntervalMs ?? DEFAULT_TICK_INTERVAL_MS}
        onReload={props.onReload ?? defaultReloadPage}
      />
    </QueryClientProvider>
  );
}
