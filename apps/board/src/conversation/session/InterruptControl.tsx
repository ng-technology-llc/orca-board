import {
  isAgentMachineReachable,
  type AgentSummary,
  type InterruptOutcome,
} from "@orca-board/contract";
import { t, type Locale } from "@orca-board/i18n";
import { useMutation } from "@tanstack/react-query";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactElement,
  type RefObject,
} from "react";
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

function clampPopoverElement(popover: HTMLElement, clampTop: boolean): void {
  const view = popover.closest(".conversation-view");
  if (view === null) return;
  const vr = view.getBoundingClientRect();
  if (vr.width <= 0) return;
  const parsedGap = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--space-md"));
  const gap = Number.isFinite(parsedGap) && parsedGap > 0 ? parsedGap : 8;
  const safeLeft = Math.max(gap, vr.left + gap);
  const safeRight = Math.min(window.innerWidth - gap, vr.right - gap);
  const maxWidth = Math.max(0, safeRight - safeLeft);
  popover.style.maxWidth = `${String(maxWidth)}px`;
  popover.style.right = "0px";
  if (clampTop) popover.style.transform = "";
  const pr = popover.getBoundingClientRect();
  const shift = pr.left < safeLeft ? -(safeLeft - pr.left) : pr.right > safeRight ? pr.right - safeRight : 0;
  if (shift !== 0) popover.style.right = `${String(shift)}px`;
  if (clampTop && pr.top < vr.top + 1) {
    const dy = Math.ceil(vr.top + 1 - pr.top);
    popover.style.transform = `translateY(calc(-50% + ${String(dy)}px))`;
  }
}

function useClampedPopover<T extends HTMLElement>(
  active: boolean,
  depKey: string | null,
  clampTop: boolean,
): RefObject<T | null> {
  const popoverRef = useRef<T | null>(null);
  useLayoutEffect(() => {
    const el = popoverRef.current;
    if (!active || el === null) return;
    clampPopoverElement(el, clampTop);
    let rafId = 0;
    const schedule = (): void => {
      cancelAnimationFrame(rafId);
      rafId = requestAnimationFrame(() => { clampPopoverElement(el, clampTop); });
    };
    const view = el.closest(".conversation-view");
    const ro = view !== null && typeof ResizeObserver !== "undefined" ? new ResizeObserver(schedule) : null;
    if (ro !== null && view !== null) ro.observe(view);
    window.addEventListener("resize", schedule);
    return () => {
      cancelAnimationFrame(rafId);
      ro?.disconnect();
      window.removeEventListener("resize", schedule);
    };
  }, [active, depKey, clampTop]);
  return popoverRef;
}

function StopConfirmDialog(props: {
  readonly locale: Locale;
  readonly agentName: string;
  readonly submitting: boolean;
  readonly onCancel: () => void;
  readonly onConfirm: () => void;
}): ReactElement {
  const bodyId = useId();
  const popoverRef = useClampedPopover<HTMLDivElement>(true, props.agentName, true);
  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === "Escape" && !props.submitting) {
      event.preventDefault();
      event.stopPropagation();
      props.onCancel();
    }
  };

  return (
    <div
      ref={popoverRef}
      className="stop-confirm-popover"
      role="alertdialog"
      aria-label={t(props.locale, "conversation.stop_confirm_title", { name: props.agentName })}
      aria-describedby={bodyId}
      title={t(props.locale, "conversation.stop_confirm_body")}
      data-testid="stop-confirm-dialog"
      onKeyDown={handleKeyDown}
    >
      <span id={bodyId} className="stop-confirm-sr-only">
        {t(props.locale, "conversation.stop_confirm_body")}
      </span>
      <span className="stop-confirm-hint">
        {t(props.locale, "conversation.stop_confirm_hint")}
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
  const feedbackKey = props.errorCode ?? props.outcome;
  const popoverRef = useClampedPopover<HTMLDivElement>(feedbackKey !== null, feedbackKey, false);
  if (feedbackKey === null) return null;
  const cardClass = props.errorCode !== null
    ? "stop-feedback-popover stop-feedback-popover--error"
    : "stop-feedback-popover";
  return (
    <div ref={popoverRef} className={cardClass}>
      {props.outcome !== null ? (
        <span className="stop-outcome-popover-text" data-testid="stop-outcome" role="status">
          {formatInterruptOutcomeLabel(props.locale, props.outcome)}
        </span>
      ) : null}
      {props.errorCode !== null ? (
        <span className="stop-error-popover-text" data-testid="stop-error" role="alert">
          <span className="inline-error-icon" aria-hidden="true" />
          <span>{formatBoardApiError(props.locale, props.errorCode)}</span>
        </span>
      ) : null}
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
      <button
        ref={stopButtonRef}
        type="button"
        className={confirming ? "danger-outline-button stop-agent-button--hidden" : "danger-outline-button"}
        data-testid="stop-agent-button"
        disabled={!canInterrupt || interruptMutation.isPending}
        tabIndex={confirming ? -1 : undefined}
        aria-hidden={confirming || undefined}
        onClick={() => { setOutcome(null); setErrorCode(null); setConfirming(true); }}
      >
        {interruptMutation.isPending ? t(locale, "conversation.stop_stopping") : t(locale, "conversation.stop_button")}
      </button>
      {confirming ? (
        <StopConfirmDialog
          locale={locale} agentName={agent.name} submitting={interruptMutation.isPending}
          onCancel={cancelConfirm} onConfirm={confirmStop}
        />
      ) : (
        <InterruptFeedback locale={locale} outcome={outcome} errorCode={errorCode} />
      )}
    </div>
  );
}
