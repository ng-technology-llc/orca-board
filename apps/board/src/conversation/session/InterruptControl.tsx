import {
  isAgentMachineReachable,
  type AgentSummary,
  type InterruptOutcome,
} from "@orca-board/contract";
import { t, type Locale } from "@orca-board/i18n";
import { useMutation } from "@tanstack/react-query";
import { useState, type ReactElement } from "react";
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

function StopConfirmDialog(props: {
  readonly locale: Locale;
  readonly agentName: string;
  readonly submitting: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}): ReactElement {
  return (
    <div
      className="stop-confirm-bar"
      role="alertdialog"
      data-testid="stop-confirm-dialog"
    >
      <div className="stop-confirm-copy">
        <strong>
          {t(props.locale, "conversation.stop_confirm_title", {
            name: props.agentName,
          })}
        </strong>
        <span>{t(props.locale, "conversation.stop_confirm_body")}</span>
      </div>
      <div className="stop-confirm-actions">
        <button
          type="button"
          className="secondary-button"
          data-testid="stop-cancel-button"
          disabled={props.submitting}
          onClick={props.onCancel}
        >
          {t(props.locale, "conversation.stop_cancel_action")}
        </button>
        <button
          type="button"
          className="danger-solid-button"
          data-testid="stop-confirm-button"
          disabled={props.submitting}
          onClick={props.onConfirm}
        >
          {props.submitting
            ? t(props.locale, "conversation.stop_stopping")
            : t(props.locale, "conversation.stop_confirm_action")}
        </button>
      </div>
    </div>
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

  if (agent === null) return null;
  const canInterrupt = agent.status !== "error" && isAgentMachineReachable(agent);
  const startConfirm = (): void => { setOutcome(null); setErrorCode(null); setConfirming(true); };
  const confirmStop = (): void => {
    if (!canInterrupt || interruptMutation.isPending) return;
    setErrorCode(null);
    setOutcome(null);
    interruptMutation.mutate({ agentId: agent.id, confirmed: true });
  };

  return (
    <div className="interrupt-control">
      <button type="button" className="danger-outline-button" data-testid="stop-agent-button" disabled={!canInterrupt || interruptMutation.isPending} onClick={startConfirm}>
        {interruptMutation.isPending ? t(locale, "conversation.stop_stopping") : t(locale, "conversation.stop_button")}
      </button>
      {confirming ? (
        <StopConfirmDialog
          locale={locale} agentName={agent.name} submitting={interruptMutation.isPending}
          onCancel={() => { setConfirming(false); }} onConfirm={confirmStop}
        />
      ) : null}
      {outcome !== null ? (
        <span className="stop-outcome-text" data-testid="stop-outcome" role="status">
          {formatInterruptOutcomeLabel(locale, outcome)}
        </span>
      ) : null}
      {errorCode !== null ? (
        <span className="inline-error-text" data-testid="stop-error" role="alert">
          {formatBoardApiError(locale, errorCode)}
        </span>
      ) : null}
    </div>
  );
}
