import type {
  AgentFileEntry,
  AgentFilesUnavailableReason,
  AgentId,
  AgentSummary,
  ListAgentFilesOutput,
} from "@orca-board/contract";
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import {
  classifyApiError,
  extractAgentFilesUnavailableReason,
  type BoardApiClientBundle,
  type BoardApiErrorCode,
} from "../../shared/api-client.ts";
import {
  handlePickerKeyNavigation,
  usePickerHighlight,
  type ComposerComboboxBinding,
  type ComposerPickerStatus,
} from "./composer-picker-shared.ts";
import {
  applyFileMentionSelection,
  buildFileOptionIds,
  extractFileMentionTrigger,
  type FileMentionTrigger,
} from "./file-mention-match.ts";

export type FileMentionError =
  | { readonly kind: "not_in_git_repo" }
  | {
      readonly kind: "unavailable";
      readonly reason: Exclude<AgentFilesUnavailableReason, "not_in_git_repo">;
    }
  | { readonly kind: "api"; readonly code: BoardApiErrorCode };

export interface FileMentionPickerState extends ComposerComboboxBinding {
  readonly status: ComposerPickerStatus;
  readonly files: readonly AgentFileEntry[];
  readonly optionIds: readonly string[];
  readonly activeIndex: number;
  readonly error: FileMentionError | null;
  readonly selectFile: (entry: AgentFileEntry) => void;
  readonly retry: () => void;
}

export interface UseFileMentionPickerParams {
  readonly apiBundle: BoardApiClientBundle;
  readonly agent: AgentSummary | null;
  readonly isLocked: boolean;
  readonly sending: boolean;
  readonly text: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  readonly isComposingRef: React.RefObject<boolean>;
  readonly onApplySelection: (nextText: string, nextCursor: number) => void;
  readonly onUnauthorized: () => void;
  readonly onVersionMismatch: () => void;
}

interface AuthCallbacks {
  readonly onUnauthorized: () => void;
  readonly onVersionMismatch: () => void;
}

interface FileFetchResult {
  readonly sessionId: number;
  readonly agentId: AgentId;
  readonly status: "ready" | "notice" | "error";
  readonly root: string | null;
  readonly files: readonly AgentFileEntry[];
  readonly error: FileMentionError | null;
}

const EMPTY_FILES: readonly AgentFileEntry[] = [];
const FILE_QUERY_DEBOUNCE_MS = 80;

function classifyFilesError(err: unknown): FileMentionError {
  const code = classifyApiError(err);
  if (code === "AGENT_FILES_UNAVAILABLE") {
    const reason = extractAgentFilesUnavailableReason(err);
    if (reason === "not_in_git_repo") return { kind: "not_in_git_repo" };
    if (reason !== null) return { kind: "unavailable", reason };
  }
  return { kind: "api", code };
}

function buildErrorResult(
  sessionId: number,
  agentId: AgentId,
  err: unknown,
  callbacks: AuthCallbacks,
): FileFetchResult {
  const code = classifyApiError(err);
  if (code === "UNAUTHORIZED") callbacks.onUnauthorized();
  else if (code === "CONTRACT_VERSION_MISMATCH") callbacks.onVersionMismatch();
  const classified = classifyFilesError(err);
  return {
    sessionId, agentId, root: null, files: EMPTY_FILES, error: classified,
    status: classified.kind === "not_in_git_repo" ? "notice" : "error",
  };
}

function buildReadyResult(
  sessionId: number,
  agentId: AgentId,
  output: ListAgentFilesOutput,
): FileFetchResult {
  return { sessionId, agentId, status: "ready", root: output.root, files: output.files, error: null };
}

function startAgentFilesRequest(params: {
  readonly apiBundle: BoardApiClientBundle;
  readonly agentId: AgentId;
  readonly query: string;
  readonly refresh: boolean;
  readonly sessionId: number;
  readonly seq: number;
  readonly requestSeqRef: React.RefObject<number>;
  readonly signal: AbortSignal;
  readonly callbacksRef: React.RefObject<AuthCallbacks>;
  readonly setResult: React.Dispatch<React.SetStateAction<FileFetchResult | null>>;
}): void {
  const { apiBundle, agentId, query, refresh, sessionId, seq, requestSeqRef, signal } = params;
  const input = { agentId, ...(query.length > 0 ? { query } : {}), ...(refresh ? { refresh: true } : {}) };
  apiBundle.client.agents.listFiles(input, { signal }).then(
    (output) => {
      if (!signal.aborted && seq === requestSeqRef.current) params.setResult(buildReadyResult(sessionId, agentId, output));
    },
    (err: unknown) => {
      if (!signal.aborted && seq === requestSeqRef.current) params.setResult(buildErrorResult(sessionId, agentId, err, params.callbacksRef.current));
    },
  );
}

function useFileMentionFetch(params: {
  readonly apiBundle: BoardApiClientBundle;
  readonly agentId: AgentId | null;
  readonly isOpen: boolean;
  readonly query: string | null;
  readonly sessionId: number;
  readonly pendingRefreshRef: React.RefObject<boolean>;
  readonly onUnauthorized: () => void;
  readonly onVersionMismatch: () => void;
}): FileFetchResult | null {
  const { apiBundle, agentId, isOpen, query, sessionId, pendingRefreshRef } = params;
  const [result, setResult] = useState<FileFetchResult | null>(null);
  const callbacksRef = useRef<AuthCallbacks>({
    onUnauthorized: params.onUnauthorized,
    onVersionMismatch: params.onVersionMismatch,
  });
  const requestSeqRef = useRef<number>(0);
  const lastFetchedRef = useRef<{ sessionId: number; agentId: AgentId | null }>({
    sessionId: -1,
    agentId: null,
  });

  useEffect(() => {
    callbacksRef.current = {
      onUnauthorized: params.onUnauthorized,
      onVersionMismatch: params.onVersionMismatch,
    };
  }, [params.onUnauthorized, params.onVersionMismatch]);

  useEffect(() => {
    if (!isOpen || agentId === null || query === null) {
      requestSeqRef.current += 1;
      return;
    }
    const isFresh =
      lastFetchedRef.current.sessionId !== sessionId ||
      lastFetchedRef.current.agentId !== agentId;
    const refresh = pendingRefreshRef.current;
    pendingRefreshRef.current = false;
    const controller = new AbortController();

    const runFetch = (): void => {
      lastFetchedRef.current = { sessionId, agentId };
      const seq = requestSeqRef.current + 1;
      requestSeqRef.current = seq;
      startAgentFilesRequest({
        apiBundle, agentId, query, refresh, sessionId, seq,
        requestSeqRef, signal: controller.signal, callbacksRef, setResult,
      });
    };

    if (isFresh || refresh) {
      runFetch();
      return () => { controller.abort(); };
    }
    const timerId = setTimeout(runFetch, FILE_QUERY_DEBOUNCE_MS);
    return () => { clearTimeout(timerId); controller.abort(); };
  }, [apiBundle, agentId, isOpen, query, sessionId, pendingRefreshRef]);

  return result;
}

function useFileMentionOpenState(
  agentId: AgentId | null,
  trigger: FileMentionTrigger | null,
): {
  readonly isOpen: boolean;
  readonly sessionId: number;
  readonly dismiss: () => void;
  readonly bumpSession: () => void;
} {
  const [dismissed, setDismissed] = useState<{ readonly agentId: AgentId; readonly start: number } | null>(null);
  if (
    dismissed !== null &&
    (trigger === null || dismissed.agentId !== agentId || dismissed.start !== trigger.start)
  ) {
    setDismissed(null);
  }
  const isDismissed =
    dismissed !== null && trigger !== null && dismissed.agentId === agentId && dismissed.start === trigger.start;
  const isOpen = trigger !== null && !isDismissed;

  const [wasOpen, setWasOpen] = useState<boolean>(false);
  const [sessionId, setSessionId] = useState<number>(0);
  if (isOpen && !wasOpen) {
    setWasOpen(true);
    setSessionId((prev) => prev + 1);
  } else if (!isOpen && wasOpen) {
    setWasOpen(false);
  }

  const dismiss = useCallback((): void => {
    if (agentId !== null && trigger !== null) setDismissed({ agentId, start: trigger.start });
  }, [agentId, trigger]);
  const bumpSession = useCallback((): void => { setSessionId((prev) => prev + 1); }, []);
  return { isOpen, sessionId, dismiss, bumpSession };
}

function deriveFilePickerView(
  isOpen: boolean,
  agentId: AgentId | null,
  sessionId: number,
  result: FileFetchResult | null,
): {
  readonly status: ComposerPickerStatus;
  readonly root: string | null;
  readonly files: readonly AgentFileEntry[];
  readonly error: FileMentionError | null;
} {
  if (!isOpen || agentId === null) return { status: "idle", root: null, files: EMPTY_FILES, error: null };
  if (result === null || result.sessionId !== sessionId || result.agentId !== agentId) {
    return { status: "loading", root: null, files: EMPTY_FILES, error: null };
  }
  return { status: result.status, root: result.root, files: result.files, error: result.error };
}

export function useFileMentionPicker(
  params: UseFileMentionPickerParams,
): FileMentionPickerState {
  const {
    apiBundle, agent, isLocked, sending, text,
    selectionStart, selectionEnd, isComposingRef, onApplySelection,
  } = params;
  const listboxId = `${useId()}-file-listbox`;
  const agentId: AgentId | null = agent !== null ? agent.id : null;
  const trigger =
    agentId !== null && !isLocked && !sending
      ? extractFileMentionTrigger(text, selectionStart, selectionEnd)
      : null;

  const { isOpen, sessionId, dismiss, bumpSession } = useFileMentionOpenState(agentId, trigger);
  const pendingRefreshRef = useRef<boolean>(false);
  const fetchResult = useFileMentionFetch({
    apiBundle, agentId, isOpen, query: trigger !== null ? trigger.query : null,
    sessionId, pendingRefreshRef,
    onUnauthorized: params.onUnauthorized, onVersionMismatch: params.onVersionMismatch,
  });
  const view = deriveFilePickerView(isOpen, agentId, sessionId, fetchResult);

  const optionIds = useMemo(() => buildFileOptionIds(listboxId, view.files), [listboxId, view.files]);
  const filterKey = `${trigger?.query ?? ""}\0${String(view.files.length)}\0${view.files[0]?.path ?? ""}`;
  const { activeIndex, setHighlightedIndex } = usePickerHighlight(
    filterKey, view.files.length, isOpen, view.status === "ready",
  );
  const activeOptionId = activeIndex >= 0 ? (optionIds[activeIndex] ?? null) : null;

  const selectFile = useCallback((entry: AgentFileEntry): void => {
    if (trigger === null || view.root === null) return;
    const applied = applyFileMentionSelection(text, trigger, view.root, entry.path);
    onApplySelection(applied.nextText, applied.nextCursor);
  }, [trigger, view.root, text, onApplySelection]);

  const retry = useCallback((): void => {
    if (!isOpen || agentId === null) return;
    pendingRefreshRef.current = true;
    bumpSession();
  }, [isOpen, agentId, bumpSession]);

  const handleKeyDown = useCallback((event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (event.nativeEvent.isComposing || isComposingRef.current) return false;
    return handlePickerKeyNavigation({
      event, isOpen, activeIndex, items: view.files,
      onDismiss: dismiss, onMoveHighlight: setHighlightedIndex, onSelect: selectFile,
    });
  }, [isComposingRef, isOpen, activeIndex, view.files, dismiss, setHighlightedIndex, selectFile]);

  return {
    isSupported: agentId !== null, isOpen, status: view.status, files: view.files,
    optionIds, activeIndex, listboxId, activeOptionId, error: view.error,
    handleKeyDown, selectFile, retry,
  };
}
