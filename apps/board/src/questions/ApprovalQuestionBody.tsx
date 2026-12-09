import type {
  ApprovalQuestionDetail,
  PendingQuestion,
  PermissionSuggestionOption,
  SubmitQuestionAnswerPayload,
} from "@orca-board/contract";
import { t, type Locale, type LocalizedText } from "@orca-board/i18n";
import { useState, type ReactElement } from "react";

export interface ApprovalQuestionBodyProps {
  readonly locale: Locale;
  readonly question: PendingQuestion;
  readonly detail: ApprovalQuestionDetail;
  readonly isSubmitting: boolean;
  readonly onSubmit: (answer: SubmitQuestionAnswerPayload) => void;
}

function formatSuggestionScope(
  locale: Locale,
  option: PermissionSuggestionOption,
  isWorkerRole: boolean,
): LocalizedText {
  if (isWorkerRole || option.destination === "session") {
    return t(locale, "questions.approval_scope_session");
  }
  return t(locale, "questions.approval_scope_local");
}

function ApprovalContextBlocks(props: {
  readonly locale: Locale;
  readonly detail: ApprovalQuestionDetail;
}): ReactElement {
  const { locale, detail } = props;
  const showInputPreview =
    detail.inputPreview !== null && detail.inputPreview !== detail.command;

  return (
    <div className="question-detail-blocks">
      <div className="question-tool-row">
        <span className="question-tool-chip">
          {t(locale, "questions.approval_tool_label", { toolName: detail.toolName })}
        </span>
      </div>
      {detail.summary !== null ? (
        <p className="question-summary-text">
          {t(locale, "questions.raw_text", { text: detail.summary })}
        </p>
      ) : null}
      {detail.command !== null ? (
        <div className="question-code-section">
          <span className="question-section-label">
            {t(locale, "questions.approval_command_label")}
          </span>
          <pre className="question-code-pre" data-testid="question-command-text">
            {t(locale, "questions.raw_text", { text: detail.command })}
          </pre>
        </div>
      ) : null}
      {showInputPreview ? (
        <div className="question-code-section">
          <span className="question-section-label">
            {t(locale, "questions.approval_input_label")}
          </span>
          <pre className="question-code-pre">
            {t(locale, "questions.raw_text", { text: detail.inputPreview ?? "" })}
          </pre>
        </div>
      ) : null}
    </div>
  );
}

function ReadOnlySuggestionsList(props: {
  readonly locale: Locale;
  readonly suggestions: readonly PermissionSuggestionOption[];
  readonly isWorkerRole: boolean;
}): ReactElement | null {
  if (props.suggestions.length === 0) return null;
  return (
    <div className="question-readonly-options">
      <span className="question-section-label">
        {t(props.locale, "questions.observed_options_readonly_label")}
      </span>
      <ul className="question-readonly-list">
        {props.suggestions.map((opt) => (
          <li key={opt.index} className="question-readonly-item">
            <span>{t(props.locale, "questions.raw_text", { text: opt.label })}</span>
            <span className="question-scope-tag">
              {formatSuggestionScope(props.locale, opt, props.isWorkerRole)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

function ApprovalDenyRow(props: {
  readonly locale: Locale;
  readonly questionId: string;
  readonly isSubmitting: boolean;
  readonly onDeny: (message?: string) => void;
}): ReactElement {
  const { locale, questionId, isSubmitting, onDeny } = props;
  const [denyMessage, setDenyMessage] = useState<string>("");

  return (
    <div className="question-deny-row">
      <input
        type="text"
        className="question-text-input"
        data-testid={`question-deny-reason-${questionId}`}
        value={denyMessage}
        disabled={isSubmitting}
        placeholder={t(locale, "questions.approval_deny_reason_placeholder")}
        aria-label={t(locale, "questions.approval_deny_reason_aria")}
        onChange={(e) => { setDenyMessage(e.currentTarget.value); }}
      />
      <button
        type="button"
        className="danger-outline-button"
        data-testid={`question-deny-${questionId}`}
        disabled={isSubmitting}
        onClick={() => {
          const trimmed = denyMessage.trim();
          onDeny(trimmed.length > 0 ? trimmed : undefined);
        }}
      >
        {isSubmitting
          ? t(locale, "questions.submitting")
          : t(locale, "questions.approval_deny_button")}
      </button>
    </div>
  );
}

function ApprovalActionControls(props: {
  readonly locale: Locale;
  readonly question: PendingQuestion;
  readonly detail: ApprovalQuestionDetail;
  readonly isSubmitting: boolean;
  readonly onSubmit: (answer: SubmitQuestionAnswerPayload) => void;
}): ReactElement {
  const { locale, question, detail, isSubmitting, onSubmit } = props;

  return (
    <div className="question-actions-panel">
      <div className="question-allow-actions">
        <button
          type="button"
          className="primary-button"
          data-testid={`question-allow-once-${question.id}`}
          disabled={isSubmitting}
          onClick={() => { onSubmit({ kind: "approval", decision: "allow" }); }}
        >
          {isSubmitting
            ? t(locale, "questions.submitting")
            : t(locale, "questions.approval_allow_once")}
        </button>
        {detail.suggestions.map((opt) => (
          <button
            key={opt.index}
            type="button"
            className="secondary-button question-suggestion-button"
            data-testid={`question-allow-suggestion-${question.id}-${String(opt.index)}`}
            disabled={isSubmitting}
            onClick={() => {
              onSubmit({ kind: "approval", decision: "allow", selectedSuggestionIndexes: [opt.index] });
            }}
          >
            <span>{t(locale, "questions.approval_allow_suggestion", { label: opt.label })}</span>
            <span className="question-scope-tag">
              {formatSuggestionScope(locale, opt, question.isWorkerRole)}
            </span>
          </button>
        ))}
      </div>
      {question.isWorkerRole && detail.suggestions.length > 0 ? (
        <p className="question-worker-note" data-testid={`question-worker-note-${question.id}`}>
          {t(locale, "questions.approval_worker_scope_note")}
        </p>
      ) : null}
      <ApprovalDenyRow
        locale={locale}
        questionId={question.id}
        isSubmitting={isSubmitting}
        onDeny={(message) => {
          onSubmit({
            kind: "approval",
            decision: "deny",
            ...(message !== undefined ? { message } : {}),
          });
        }}
      />
    </div>
  );
}

export function ApprovalQuestionBody(props: ApprovalQuestionBodyProps): ReactElement {
  const { locale, question, detail, isSubmitting, onSubmit } = props;

  return (
    <div className="question-body">
      <ApprovalContextBlocks locale={locale} detail={detail} />
      {question.answerableOnBoard ? (
        <ApprovalActionControls
          locale={locale}
          question={question}
          detail={detail}
          isSubmitting={isSubmitting}
          onSubmit={onSubmit}
        />
      ) : (
        <ReadOnlySuggestionsList
          locale={locale}
          suggestions={detail.suggestions}
          isWorkerRole={question.isWorkerRole}
        />
      )}
    </div>
  );
}
