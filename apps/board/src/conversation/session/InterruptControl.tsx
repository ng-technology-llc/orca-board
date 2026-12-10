import {
  isAgentMachineReachable,
  type AgentSummary,
  type InterruptOutcome,
} from "@orca-board/contract";
import { t, type Locale } from "@orca-board/i18n";
import { useMutation } from "@tanstack/react-query";
import { useEffect, useRef, useState, type KeyboardEvent, type ReactElement } from "react";
import {
  classifyApiError,
  type BoardApiClientBundle,
  type BoardApiErrorCode,
} from "../../shared/api-client.ts";
import { formatBoardApiError, formatInterruptOutcomeLabel } from "../../agents/labels.ts";

export interface InterruptControlProps {
  readonly locale: Locale;
  readonly apiBundle: BoardApiClientBundle;
  readonly agent: AgentSummary | null;
  readonly onUnauthorized: () => void;
  readonly onVersionMismatch: () => void;
}

function StopConfirmActions(props: {
  readonly locale: Locale;
  readonly submitting: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}): ReactElement {
  const cancelButtonRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    cancelButtonRef.current?.focus();
  }, []);

  return (
    <div className="stop-confirm-actions">
      <button
        ref={cancelButtonRef}
        type="button"
        className="secondary-button stop-confirm-action-button"
        data-testid="stop-cancel-button"
        disabled={props.submitting}
        onClick={props.onCancel}
      >
        {t(props.locale, "conversation.stop_cancel_action")}
      </button>
      <button
        type="button"
        className="danger-solid-button stop-confirm-action-button"
        data-testid="stop-confirm-button"
        disabled={props.submitting}
        onClick={props.onConfirm}
      >
        {props.submitting
          ? t(props.locale, "conversation.stop_stopping")
          : t(props.locale, "conversation.stop_confirm_action")}
      </button>
    </div>
  );
}

function StopConfirmDialog(props: {
  readonly locale: Locale;
  readonly agentName: string;
  readonly submitting: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}): ReactElement {
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === "Escape" && !props.submitting) {
      event.preventDefault();
      event.stopPropagation();
      props.onCancel();
    }
  };

  return (
    <div
      className="stop-confirm-bar"
      role="alertdialog"
      aria-label={t(props.locale, "conversation.stop_confirm_title", { name: props.agentName })}
      title={t(props.locale, "conversation.stop_confirm_body")}
      data-testid="stop-confirm-dialog"
      onKeyDown={handleKeyDown}
    >
      <span className="stop-confirm-text">
        <span className="stop-confirm-label">
          {t(props.locale, "conversation.stop_confirm_title", { name: props.agentName })}
        </span>
        <span className="stop-confirm-hint">
          {t(props.locale, "conversation.stop_confirm_hint")}
        </span>
      </span>
      <StopConfirmActions
        locale={props.locale}
        submitting={props.submitting}
        onCancel={props.onCancel}
        onConfirm={props.onConfirm}
      />
    </div>
  );
}

function useFocusReturnOnCancel(
  confirming: boolean,
): React.RefObject<HTMLButtonElement | null> {
  const stopButtonRef = useRef<HTMLButtonElement | null>(null);
  const wasConfirmingRef = useRef<boolean>(false);

  useEffect(() => {
    if (confirming) {
      wasConfirmingRef.current = true;
      return;
    }
    if (wasConfirmingRef.current) {
      wasConfirmingRef.current = false;
      stopButtonRef.current?.focus();
    }
  }, [confirming]);

  return stopButtonRef;
}

function InterruptFeedback(props: {
  readonly locale: Locale;
  readonly outcome: InterruptOutcome | null;
  readonly errorCode: BoardApiErrorCode | null;
}): ReactElement | null {
  return (
    <>
      {props.outcome !== null ? (
        <span className="stop-outcome-text" data-testid="stop-outcome" role="status">
          {formatInterruptOutcomeLabel(props.locale, props.outcome)}
        </span>
      ) : null}
      {props.errorCode !== null ? (
        <span className="inline-error-text" data-testid="stop-error" role="alert">
          <span className="inline-error-icon" aria-hidden="true" />
          <span>{formatBoardApiError(props.locale, props.errorCode)}</span>
        </span>
      ) : null}
    </>
  );
}

export function InterruptControl(
  props: InterruptControlProps,
): ReactElement | null {
  const { locale, apiBundle, agent, onUnauthorized, onVersionMismatch } = props;
  const [confirming, setConfirming] = useState<boolean>(false);
  const [outcome, setOutcome] = useState<InterruptOutcome | null>(null);
  const [errorCode, setErrorCode] = useState<BoardApiErrorCode | null>(null);

  const interruptMutation = useMutation(
    apiBundle.orpc.agents.interrupt.mutationOptions({
      onSuccess: (res) => { setOutcome(res.outcome); setConfirming(false); },
      onError: (err: unknown) => {
        const code = classifyApiError(err);
        setConfirming(false);
        if (code === "UNAUTHORIZED") onUnauthorized();
        else if (code === "CONTRACT_VERSION_MISMATCH") onVersionMismatch();
        else setErrorCode(code);
      },
    }),
  );

  const cancelConfirm = (): void => { if (!interruptMutation.isPending) setConfirming(false); };
  const stopButtonRef = useFocusReturnOnCancel(confirming);

  if (agent === null) return null;
  const canInterrupt = agent.status !== "error" && isAgentMachineReachable(agent);
  const confirmStop = (): void => {
    if (!canInterrupt || interruptMutation.isPending) return;
    setErrorCode(null);
    setOutcome(null);
    interruptMutation.mutate({ agentId: agent.id, confirmed: true });
  };

  return (
    <div className="interrupt-control">
      {confirming ? (
        <StopConfirmDialog
          locale={locale} agentName={agent.name} submitting={interruptMutation.isPending}
          onCancel={cancelConfirm} onConfirm={confirmStop}
        />
      ) : (
        <button
          ref={stopButtonRef} type="button" className="danger-outline-button" data-testid="stop-agent-button"
          disabled={!canInterrupt || interruptMutation.isPending}
          onClick={() => { setOutcome(null); setErrorCode(null); setConfirming(true); }}
        >
          {interruptMutation.isPending ? t(locale, "conversation.stop_stopping") : t(locale, "conversation.stop_button")}
        </button>
      )}
      <InterruptFeedback locale={locale} outcome={outcome} errorCode={errorCode} />
    </div>
  );
}
