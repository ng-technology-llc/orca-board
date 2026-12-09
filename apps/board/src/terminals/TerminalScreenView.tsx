import type {
  PlainTerminalSummary,
  ReadTerminalScreenOutput,
  TerminalId,
} from "@orca-board/contract";
import { t, type Locale, type LocalizedText } from "@orca-board/i18n";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState, type ReactElement } from "react";
import {
  classifyApiError,
  type BoardApiClientBundle,
  type BoardApiErrorCode,
} from "../shared/api-client.ts";
import {
  formatBoardApiError,
  formatTerminalIncompleteLabel,
} from "../agents/labels.ts";
import { sanitizeTerminalScreenText } from "./terminal-sanitizer.ts";

export interface TerminalScreenViewProps {
  readonly locale: Locale;
  readonly apiBundle: BoardApiClientBundle;
  readonly terminalId: TerminalId;
  readonly titleText: LocalizedText;
  readonly subtitleCommand?: string | null;
  readonly noticeBanner?: LocalizedText | null;
  readonly exited?: boolean;
  readonly embedded?: boolean;
  readonly onBack?: () => void;
  readonly backLabel?: LocalizedText;
  readonly onUnauthorized: () => void;
  readonly onVersionMismatch: () => void;
}

const DEFAULT_SCREEN_LINES = 200;

function TerminalHeaderActions(props: {
  readonly locale: Locale;
  readonly data: ReadTerminalScreenOutput | undefined;
  readonly loading: boolean;
  readonly exited: boolean;
  readonly onRefresh: () => void;
}): ReactElement {
  return (
    <>
      {props.data !== undefined ? (
        <span className="terminal-dimensions">
          {t(props.locale, "conversation.terminal_dimensions", {
            cols: props.data.cols,
            rows: props.data.rows,
          })}
        </span>
      ) : null}
      <button
        type="button"
        className="secondary-button"
        data-testid="terminal-refresh-button"
        disabled={props.loading || props.exited}
        onClick={props.onRefresh}
      >
        {t(props.locale, "conversation.terminal_refresh")}
      </button>
    </>
  );
}

function TerminalHeaderBar(props: {
  readonly locale: Locale;
  readonly titleText: LocalizedText;
  readonly subtitleCommand: string | null;
  readonly embedded: boolean;
  readonly data: ReadTerminalScreenOutput | undefined;
  readonly loading: boolean;
  readonly exited: boolean;
  readonly onBack: (() => void) | undefined;
  readonly backLabel: LocalizedText | undefined;
  readonly onRefresh: () => void;
}): ReactElement {
  const actions = (
    <TerminalHeaderActions
      locale={props.locale}
      data={props.data}
      loading={props.loading}
      exited={props.exited}
      onRefresh={props.onRefresh}
    />
  );
  if (props.embedded) {
    return (
      <div className="terminal-embedded-bar">
        <span className="readonly-pill">
          {t(props.locale, "conversation.terminal_readonly_badge")}
        </span>
        {actions}
      </div>
    );
  }
  return (
    <header className="detail-header">
      <div className="detail-header-left">
        {props.onBack !== undefined ? (
          <button
            type="button"
            className="detail-back-button"
            data-testid="detail-back-button"
            onClick={props.onBack}
          >
            {props.backLabel ?? t(props.locale, "board.back_to_list")}
          </button>
        ) : null}
        <h2 className="detail-title">{props.titleText}</h2>
        {props.subtitleCommand !== null ? (
          <code className="plain-terminal-command">
            {t(props.locale, "board.plain_terminal_command", {
              command: props.subtitleCommand,
            })}
          </code>
        ) : null}
        <span className="readonly-pill">
          {t(props.locale, "conversation.terminal_readonly_badge")}
        </span>
      </div>
      <div className="detail-header-right">{actions}</div>
    </header>
  );
}

function TerminalScreenBody(props: {
  readonly locale: Locale;
  readonly loading: boolean;
  readonly data: ReadTerminalScreenOutput | undefined;
}): ReactElement {
  if (props.loading && props.data === undefined) {
    return (
      <p className="detail-loading-text">
        {t(props.locale, "conversation.terminal_loading")}
      </p>
    );
  }
  if (props.data === undefined) return <div />;
  const sanitizedContent = sanitizeTerminalScreenText(props.data.content);
  if (sanitizedContent.length === 0) {
    return (
      <p className="detail-loading-text">
        {t(props.locale, "conversation.terminal_empty")}
      </p>
    );
  }
  return (
    <pre className="terminal-screen-pre" data-testid="terminal-screen-content">
      {t(props.locale, "conversation.raw_text", { text: sanitizedContent })}
    </pre>
  );
}

function TerminalNotices(props: {
  readonly locale: Locale;
  readonly noticeBanner: LocalizedText | null;
  readonly exited: boolean;
  readonly errorCode: BoardApiErrorCode | null;
  readonly data: ReadTerminalScreenOutput | undefined;
}): ReactElement {
  return (
    <>
      {props.noticeBanner !== null ? (
        <div className="detail-notice detail-notice--info" role="status">
          {props.noticeBanner}
        </div>
      ) : null}
      {props.exited ? (
        <div className="detail-notice detail-notice--warning" role="status">
          {t(props.locale, "conversation.terminal_exited")}
        </div>
      ) : null}
      {props.errorCode !== null ? (
        <div className="detail-notice detail-notice--error" role="alert">
          {formatBoardApiError(props.locale, props.errorCode)}
        </div>
      ) : null}
      {props.data !== undefined &&
      props.data.incomplete &&
      props.data.incompleteReason !== null ? (
        <div
          className="detail-notice detail-notice--warning"
          data-testid="terminal-incomplete-banner"
          role="status"
        >
          {formatTerminalIncompleteLabel(props.locale, props.data.incompleteReason)}
        </div>
      ) : null}
    </>
  );
}

export function TerminalScreenView(
  props: TerminalScreenViewProps,
): ReactElement {
  const exited = props.exited === true;
  const embedded = props.embedded === true;
  const [refreshNonce, setRefreshNonce] = useState<number>(0);
  const baseQueryOptions = props.apiBundle.orpc.terminals.readScreen.queryOptions(
    {
      input: { terminalId: props.terminalId, lines: DEFAULT_SCREEN_LINES },
    },
  );
  const query = useQuery({
    ...baseQueryOptions,
    queryKey: [...baseQueryOptions.queryKey, refreshNonce],
    enabled: !exited,
  });

  const errorCode: BoardApiErrorCode | null =
    query.error !== null ? classifyApiError(query.error) : null;

  const { onUnauthorized, onVersionMismatch } = props;
  useEffect(() => {
    if (errorCode === "UNAUTHORIZED") onUnauthorized();
    else if (errorCode === "CONTRACT_VERSION_MISMATCH") onVersionMismatch();
  }, [errorCode, onUnauthorized, onVersionMismatch]);

  return (
    <section
      className={`terminal-screen-view${embedded ? " terminal-screen-view--embedded" : ""}`}
      data-testid="terminal-screen-view"
    >
      <TerminalHeaderBar
        locale={props.locale}
        titleText={props.titleText}
        subtitleCommand={props.subtitleCommand ?? null}
        embedded={embedded}
        data={query.data}
        loading={query.isFetching}
        exited={exited}
        onBack={props.onBack}
        backLabel={props.backLabel}
        onRefresh={() => {
          setRefreshNonce((n) => n + 1);
        }}
      />
      <TerminalNotices
        locale={props.locale}
        noticeBanner={props.noticeBanner ?? null}
        exited={exited}
        errorCode={errorCode}
        data={query.data}
      />
      <div className="terminal-screen-body">
        <TerminalScreenBody
          locale={props.locale}
          loading={query.isFetching}
          data={query.data}
        />
      </div>
    </section>
  );
}

export function PlainTerminalDetailView(props: {
  readonly locale: Locale;
  readonly apiBundle: BoardApiClientBundle;
  readonly terminalId: TerminalId;
  readonly terminal: PlainTerminalSummary | null;
  readonly onBack: () => void;
  readonly onUnauthorized: () => void;
  readonly onVersionMismatch: () => void;
}): ReactElement {
  return (
    <TerminalScreenView
      locale={props.locale}
      apiBundle={props.apiBundle}
      terminalId={props.terminalId}
      titleText={t(props.locale, "board.plain_terminal_name", {
        name: props.terminal?.name ?? props.terminalId,
      })}
      subtitleCommand={props.terminal?.command ?? null}
      exited={props.terminal === null}
      onBack={props.onBack}
      onUnauthorized={props.onUnauthorized}
      onVersionMismatch={props.onVersionMismatch}
    />
  );
}
