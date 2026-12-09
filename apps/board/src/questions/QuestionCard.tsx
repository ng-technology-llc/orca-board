import type {
  AgentId,
  LoginQuestionDetail,
  PendingQuestion,
  QuestionId,
  QuestionKind,
  SubmitQuestionAnswerPayload,
} from "@orca-board/contract";
import { t, type Locale, type LocalizedText } from "@orca-board/i18n";
import type { ReactElement } from "react";
import { formatStatusDuration } from "../shared/duration.ts";
import { formatProviderLabel } from "../agents/labels.ts";
import { sanitizeTerminalScreenText } from "../terminals/terminal-sanitizer.ts";
import { ApprovalQuestionBody } from "./ApprovalQuestionBody.tsx";
import { AskUserQuestionBody } from "./AskUserQuestionBody.tsx";

export interface QuestionCardProps {
  readonly locale: Locale;
  readonly question: PendingQuestion;
  readonly referenceNowMs: number;
  readonly isSubmitting: boolean;
  readonly isFocused: boolean;
  readonly onSubmitAnswer: (
    questionId: QuestionId,
    answer: SubmitQuestionAnswerPayload,
  ) => void;
  readonly onOpenAgentConversation?: (agentId: AgentId) => void;
}

function formatQuestionKindLabel(locale: Locale, kind: QuestionKind): LocalizedText {
  switch (kind) {
    case "approval":
      return t(locale, "questions.kind_approval");
    case "ask_user":
      return t(locale, "questions.kind_ask_user");
    case "login":
      return t(locale, "questions.kind_login");
  }
}

function LoginQuestionBody(props: {
  readonly locale: Locale;
  readonly question: PendingQuestion;
  readonly detail: LoginQuestionDetail;
}): ReactElement {
  const { locale, question, detail } = props;
  const machine = question.machineLabel ?? question.machineCode;
  const notice =
    detail.scope === "machine"
      ? t(locale, "questions.login_machine_notice", { machine })
      : t(locale, "questions.login_agent_notice", { machine });

  return (
    <div className="question-login-notice" data-testid={`question-login-notice-${question.id}`} role="status">
      <p className="question-login-text">{notice}</p>
      {detail.reason !== null ? (
        <p className="question-login-reason">{t(locale, "questions.raw_text", { text: detail.reason })}</p>
      ) : null}
    </div>
  );
}

function QuestionCardBadges(props: {
  readonly locale: Locale;
  readonly question: PendingQuestion;
}): ReactElement {
  const { locale, question } = props;
  return (
    <div className="question-card-badges">
      <span className="question-number-badge">
        {t(locale, "questions.number_label", { number: question.questionNumber })}
      </span>
      <span className={`question-kind-badge question-kind-badge--${question.kind}`}>
        {formatQuestionKindLabel(locale, question.kind)}
      </span>
      {question.kind === "login" ? (
        <span className="question-mode-badge question-mode-badge--login">
          {t(locale, "questions.source_login_only_badge")}
        </span>
      ) : !question.answerableOnBoard ? (
        <span className="question-mode-badge question-mode-badge--terminal" data-testid={`question-terminal-badge-${question.id}`}>
          {t(locale, "questions.source_terminal_only_badge")}
        </span>
      ) : null}
      {question.isWorkerRole ? (
        <span className="question-mode-badge question-mode-badge--worker">
          {t(locale, "questions.worker_role_badge")}
        </span>
      ) : null}
    </div>
  );
}

function QuestionCardHeader(props: {
  readonly locale: Locale;
  readonly question: PendingQuestion;
  readonly referenceNowMs: number;
  readonly onOpenAgentConversation?: (agentId: AgentId) => void;
}): ReactElement {
  const { locale, question, referenceNowMs, onOpenAgentConversation } = props;
  const machineDisplay = question.machineLabel ?? question.machineCode;
  const agentId = question.agentId;

  return (
    <header className="question-card-header">
      <QuestionCardBadges locale={locale} question={question} />
      <div className="question-card-meta">
        <span className="question-agent-label">
          {question.agentName !== null
            ? t(locale, "questions.raw_text", { text: question.agentName })
            : t(locale, "questions.agent_unknown")}
        </span>
        {question.provider !== null ? (
          <span className="question-meta-sep">{formatProviderLabel(locale, question.provider)}</span>
        ) : null}
        <span className="machine-tag">{t(locale, "board.machine_label", { label: machineDisplay })}</span>
        <span className="question-duration">{formatStatusDuration(locale, question.askedAt, referenceNowMs)}</span>
        {agentId !== null && onOpenAgentConversation !== undefined ? (
          <button
            type="button"
            className="link-action-button"
            data-testid={`question-open-agent-${question.id}`}
            onClick={() => { onOpenAgentConversation(agentId); }}
          >
            {t(locale, "questions.open_conversation_button")}
          </button>
        ) : null}
      </div>
    </header>
  );
}

function QuestionCardBodyContent(props: {
  readonly locale: Locale;
  readonly question: PendingQuestion;
  readonly isSubmitting: boolean;
  readonly onSubmitAnswer: (
    questionId: QuestionId,
    answer: SubmitQuestionAnswerPayload,
  ) => void;
}): ReactElement | null {
  const { locale, question, isSubmitting, onSubmitAnswer } = props;
  if (question.kind === "login" && question.login !== undefined) {
    return <LoginQuestionBody locale={locale} question={question} detail={question.login} />;
  }
  if (question.kind === "approval" && question.approval !== undefined) {
    return (
      <ApprovalQuestionBody
        locale={locale} question={question} detail={question.approval} isSubmitting={isSubmitting}
        onSubmit={(answer) => { onSubmitAnswer(question.id, answer); }}
      />
    );
  }
  if (question.kind === "ask_user" && question.askUser !== undefined) {
    return (
      <AskUserQuestionBody
        locale={locale} question={question} detail={question.askUser} isSubmitting={isSubmitting}
        onSubmit={(answer) => { onSubmitAnswer(question.id, answer); }}
      />
    );
  }
  return null;
}

export function QuestionCard(props: QuestionCardProps): ReactElement {
  const { locale, question, isSubmitting, isFocused, onSubmitAnswer } = props;
  const isObservedReadOnly = !question.answerableOnBoard && question.kind !== "login";
  const fallbackScreen =
    question.kind !== "login" ? (question.observedFallbackScreen ?? null) : null;

  return (
    <article
      className={`question-card${isFocused ? " question-card--focused" : ""}${isObservedReadOnly ? " question-card--readonly" : ""}`}
      data-testid={`question-card-${question.id}`}
      data-question-kind={question.kind}
      data-answerable={question.answerableOnBoard ? "true" : "false"}
    >
      <QuestionCardHeader
        locale={locale} question={question} referenceNowMs={props.referenceNowMs}
        {...(props.onOpenAgentConversation !== undefined ? { onOpenAgentConversation: props.onOpenAgentConversation } : {})}
      />
      {isObservedReadOnly ? (
        <div className="question-observed-banner" data-testid={`question-observed-notice-${question.id}`} role="status">
          {t(locale, "questions.observed_notice")}
        </div>
      ) : null}
      <QuestionCardBodyContent
        locale={locale} question={question} isSubmitting={isSubmitting} onSubmitAnswer={onSubmitAnswer}
      />
      {fallbackScreen !== null ? (
        <div className="question-code-section">
          <span className="question-section-label">
            {t(locale, "questions.observed_fallback_screen_label")}
          </span>
          <pre className="question-terminal-pre" data-testid="question-fallback-screen">
            {t(locale, "questions.raw_text", { text: sanitizeTerminalScreenText(fallbackScreen) })}
          </pre>
        </div>
      ) : null}
    </article>
  );
}
