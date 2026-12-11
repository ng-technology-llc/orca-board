import {
  type AgentSummary,
  type SendAgentMessageOutput,
} from "@orca-board/contract";
import { t, type Locale } from "@orca-board/i18n";
import {
  type DragEvent,
  type ReactElement,
} from "react";
import type { BoardApiClientBundle } from "../../shared/api-client.ts";
import { extractClipboardImageFiles } from "./image-attachments.ts";
import { formatAgentDisplayName, formatBoardApiError } from "../../agents/labels.ts";
import type { OwnerSendClient } from "./owner-send-client.ts";
import {
  useComposerController,
  type ComposerController,
} from "./use-composer.ts";
import {
  ComposerImageStrip,
  ComposerLockBanner,
  getComposerLockInfo,
} from "./ComposerLockBanner.tsx";
import { ComposerInputBar } from "./ComposerInputBar.tsx";

export interface MessageComposerProps {
  readonly locale: Locale;
  readonly apiBundle: BoardApiClientBundle;
  readonly ownerSendClient: OwnerSendClient;
  readonly agent: AgentSummary | null;
  readonly viewingPreviousSession: boolean;
  readonly onBackToCurrentSession: () => void;
  readonly onOpenTerminalFallback: () => void;
  readonly onMessageSent: (
    output: SendAgentMessageOutput,
    sentText: string,
  ) => void;
  readonly onUnauthorized: () => void;
  readonly onVersionMismatch: () => void;
}

function ComposerBelowNotices(props: {
  readonly locale: Locale;
  readonly agent: AgentSummary | null;
  readonly lockInfo: ReturnType<typeof getComposerLockInfo>;
  readonly ctrl: ComposerController;
}): ReactElement {
  return (
    <>
      {props.ctrl.errorCode !== null ? (
        <div className="composer-error-row" data-testid="composer-error" role="alert">
          <span className="composer-error-icon" aria-hidden="true" />
          <span>{formatBoardApiError(props.locale, props.ctrl.errorCode)}</span>
          {props.ctrl.errorCode === "TERMINAL_NOT_READY" ? (
            props.ctrl.hasFailedImage ? (
              <button
                type="button"
                className="composer-error-retry"
                data-testid="composer-retry-upload-button"
                disabled={props.lockInfo !== null || props.ctrl.sending}
                onClick={props.ctrl.retryFailedImages}
              >
                {t(props.locale, "conversation.composer_retry_upload")}
              </button>
            ) : (
              <button
                type="button"
                className="composer-error-retry"
                data-testid="composer-retry-button"
                disabled={!props.ctrl.canSubmit}
                onClick={props.ctrl.send}
              >
                {t(props.locale, "conversation.composer_retry_send")}
              </button>
            )
          ) : null}
        </div>
      ) : null}
      {props.lockInfo === null && props.agent !== null && props.agent.status === "working" ? (
        <p className="composer-working-hint" data-testid="composer-working-hint">
          {t(props.locale, "conversation.composer_working_hint")}
        </p>
      ) : null}
    </>
  );
}

function handleComposerDrop(
  event: DragEvent<HTMLFormElement>,
  ctrl: { readonly addFiles: (files: readonly File[]) => void },
): void {
  const dropped = extractClipboardImageFiles(event.dataTransfer);
  if (dropped.length > 0) {
    event.preventDefault();
    ctrl.addFiles(dropped);
  }
}

export function MessageComposer(props: MessageComposerProps): ReactElement {
  const { locale, agent } = props;
  const lockInfo = getComposerLockInfo(locale, agent, props.viewingPreviousSession);
  const isLocked = lockInfo !== null;
  const ctrl = useComposerController({
    apiBundle: props.apiBundle,
    ownerSendClient: props.ownerSendClient,
    agent,
    isLocked,
    onMessageSent: props.onMessageSent,
    onUnauthorized: props.onUnauthorized,
    onVersionMismatch: props.onVersionMismatch,
  });

  return (
    <form
      className={`message-composer${isLocked ? " message-composer--locked" : ""}`}
      data-testid="message-composer"
      onDragOver={(e) => {
        if (!isLocked) e.preventDefault();
      }}
      onDrop={(e) => { handleComposerDrop(e, ctrl); }}
      onSubmit={(e) => {
        e.preventDefault();
        ctrl.send();
      }}
    >
      <div className="composer-inner">
        {lockInfo !== null ? (
          <ComposerLockBanner
            locale={locale}
            lockInfo={lockInfo}
            onBackToCurrentSession={props.onBackToCurrentSession}
            onOpenTerminalFallback={props.onOpenTerminalFallback}
          />
        ) : null}
        <ComposerImageStrip
          locale={locale}
          images={ctrl.images}
          disabled={ctrl.sending}
          canRetry={!isLocked && !ctrl.sending}
          onRetry={ctrl.retryImage}
          onRemove={ctrl.removeImage}
        />
        <ComposerInputBar
          locale={locale}
          apiBundle={props.apiBundle}
          agent={agent}
          agentName={agent !== null ? formatAgentDisplayName(locale, agent) : ""}
          isLocked={isLocked}
          ctrl={ctrl}
          onUnauthorized={props.onUnauthorized}
          onVersionMismatch={props.onVersionMismatch}
        />
        <ComposerBelowNotices locale={locale} agent={agent} lockInfo={lockInfo} ctrl={ctrl} />
      </div>
    </form>
  );
}
