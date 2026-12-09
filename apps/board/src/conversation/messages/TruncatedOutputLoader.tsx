import type {
  AgentId,
  ConversationCursor,
  ConversationSessionId,
  OutputRefId,
} from "@orca-board/contract";
import { t, type Locale } from "@orca-board/i18n";
import { useMutation } from "@tanstack/react-query";
import { useState, type ReactElement } from "react";
import {
  classifyApiError,
  type BoardApiClientBundle,
  type BoardApiErrorCode,
} from "../../shared/api-client.ts";
import { formatBoardApiError } from "../../agents/labels.ts";

export interface TruncatedOutputLoaderProps {
  readonly locale: Locale;
  readonly apiBundle: BoardApiClientBundle;
  readonly agentId: AgentId;
  readonly sessionId: ConversationSessionId;
  readonly outputId: OutputRefId;
  readonly testId?: string;
  readonly onUnauthorized: () => void;
  readonly onVersionMismatch: () => void;
}

interface LoadedOutputState {
  readonly chunks: readonly string[];
  readonly hasMore: boolean;
  readonly nextCursor: ConversationCursor | null;
  readonly errorCode: BoardApiErrorCode | null;
}

export function TruncatedOutputLoader(
  props: TruncatedOutputLoaderProps,
): ReactElement {
  const [state, setState] = useState<LoadedOutputState>({
    chunks: [], hasMore: true, nextCursor: null, errorCode: null,
  });
  const loadMutation = useMutation({
    mutationFn: (cursor: ConversationCursor | null) =>
      props.apiBundle.client.conversations.getOutput({
        agentId: props.agentId,
        outputId: props.outputId,
        sessionId: props.sessionId,
        ...(cursor !== null ? { cursor } : {}),
      }),
    onSuccess: (res) => {
      setState((prev) => ({
        chunks: [...prev.chunks, res.content],
        hasMore: res.hasMore,
        nextCursor: res.nextCursor,
        errorCode: null,
      }));
    },
    onError: (err: unknown) => {
      const code = classifyApiError(err);
      if (code === "UNAUTHORIZED") props.onUnauthorized();
      else if (code === "CONTRACT_VERSION_MISMATCH") props.onVersionMismatch();
      else setState((prev) => ({ ...prev, errorCode: code }));
    },
  });

  const loadedAny = state.chunks.length > 0;
  const buttonLabel = loadMutation.isPending
    ? t(props.locale, "conversation.loading_full_content")
    : loadedAny
      ? t(props.locale, "conversation.load_more_content")
      : t(props.locale, "conversation.load_full_content");

  return (
    <div className="truncated-loader" data-testid={props.testId}>
      {loadedAny ? (
        <pre className="truncated-full-pre" data-testid="loaded-full-output">
          {t(props.locale, "conversation.raw_text", { text: state.chunks.join("") })}
        </pre>
      ) : null}
      {state.errorCode !== null ? (
        <p className="inline-error-text" role="alert">
          {formatBoardApiError(props.locale, state.errorCode)}
        </p>
      ) : null}
      {state.hasMore ? (
        <button
          type="button" className="link-action-button" data-testid="load-full-output-button"
          disabled={loadMutation.isPending}
          onClick={() => { loadMutation.mutate(state.nextCursor); }}
        >
          {buttonLabel}
        </button>
      ) : null}
    </div>
  );
}
