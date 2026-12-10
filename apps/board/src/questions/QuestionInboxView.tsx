import type { AgentId, ProjectQuestionGroup, QuestionId, SubmitQuestionAnswerPayload } from "@orca-board/contract";
import { t, type Locale, type LocalizedText } from "@orca-board/i18n";
import type { ReactElement } from "react";
import { formatBoardApiError } from "../agents/labels.ts";
import type { QuestionFeedbackNotice } from "./question-store.ts";
import type { QuestionsController } from "./use-questions.ts";
import { QuestionCard } from "./QuestionCard.tsx";

export interface QuestionInboxViewProps {
  readonly locale: Locale;
  readonly controller: QuestionsController;
  readonly referenceNowMs: number;
  readonly focusAgentId: AgentId | null;
  readonly onBack: () => void;
  readonly onOpenAgentConversation: (agentId: AgentId) => void;
}

function formatFeedbackText(locale: Locale, feedback: QuestionFeedbackNotice): LocalizedText {
  switch (feedback.kind) {
    case "answered":
      return t(locale, "questions.feedback_answered");
    case "already_answered":
      return t(locale, "questions.feedback_already_answered");
    case "withdrawn":
      return t(locale, "questions.feedback_withdrawn");
    case "error":
      return formatBoardApiError(locale, feedback.errorCode);
  }
}

function getFeedbackTone(feedback: QuestionFeedbackNotice): "info" | "warning" | "error" {
  if (feedback.kind === "answered") return "info";
  if (feedback.kind === "error") return "error";
  return "warning";
}

function QuestionInboxHeader(props: {
  readonly locale: Locale;
  readonly totalCount: number;
  readonly isLoading: boolean;
  readonly onBack: () => void;
  readonly onRefresh: () => void;
}): ReactElement {
  const { locale, totalCount, isLoading } = props;
  return (
    <header className="detail-header question-inbox-header">
      <div className="detail-header-left">
        <button type="button" className="detail-back-button" data-testid="detail-back-button" onClick={props.onBack}>
          {t(locale, "board.back_to_list")}
        </button>
        <div className="question-inbox-title-group">
          <h2 className="detail-title">{t(locale, "questions.view_title")}</h2>
          <span className="summary-pill summary-pill--waiting" data-testid="questions-total-badge">
            {t(locale, "questions.nav_count", { count: totalCount })}
          </span>
        </div>
      </div>
      <div className="detail-header-right">
        <button
          type="button"
          className="secondary-button"
          data-testid="questions-refresh-button"
          disabled={isLoading}
          onClick={props.onRefresh}
        >
          {isLoading ? t(locale, "questions.refreshing_button") : t(locale, "questions.refresh_button")}
        </button>
      </div>
    </header>
  );
}

function QuestionInboxBanners(props: {
  readonly locale: Locale;
  readonly controller: QuestionsController;
}): ReactElement {
  const { locale, controller } = props;
  const { feedback, errorCode } = controller.snapshot;
  const feedbackIsError = feedback !== null && feedback.kind === "error";

  return (
    <>
      {feedback !== null ? (
        <div
          className={
            feedbackIsError
              ? "question-inline-error"
              : `detail-notice detail-notice--${getFeedbackTone(feedback)}`
          }
          data-testid="questions-feedback-banner"
          role={feedbackIsError ? "alert" : "status"}
        >
          <span className={feedbackIsError ? "question-inline-error-text" : ""}>
            {formatFeedbackText(locale, feedback)}
          </span>
          <button
            type="button"
            className="secondary-button"
            data-testid="questions-feedback-dismiss"
            onClick={controller.dismissFeedback}
          >
            {t(locale, "questions.error_stale_dismiss")}
          </button>
        </div>
      ) : null}
      {errorCode !== null ? (
        <div className="question-inline-error" data-testid="questions-error-banner" role="alert">
          <span className="question-inline-error-text">{formatBoardApiError(locale, errorCode)}</span>
          <button type="button" className="secondary-button" onClick={controller.refresh}>
            {t(locale, "questions.refresh_button")}
          </button>
        </div>
      ) : null}
    </>
  );
}

function QuestionGroupSection(props: {
  readonly locale: Locale;
  readonly group: ProjectQuestionGroup;
  readonly referenceNowMs: number;
  readonly submittingIds: ReadonlySet<QuestionId>;
  readonly focusAgentId: AgentId | null;
  readonly onSubmitAnswer: (questionId: QuestionId, answer: SubmitQuestionAnswerPayload) => void;
  readonly onOpenAgentConversation: (agentId: AgentId) => void;
}): ReactElement {
  const { locale, group } = props;
  const groupKey = group.projectId ?? "__unassigned__";
  const groupTitle =
    group.projectName !== null
      ? t(locale, "questions.project_title", { name: group.projectName })
      : t(locale, "questions.project_unassigned");

  return (
    <section className="question-group" data-testid={`question-group-${groupKey}`}>
      <header className="question-group-header">
        <h3 className="question-group-title">{groupTitle}</h3>
        <span className="project-count">
          {t(locale, "questions.project_count", { count: group.questions.length })}
        </span>
      </header>
      <div className="question-cards-list">
        {group.questions.map((question) => (
          <QuestionCard
            key={question.id}
            locale={locale}
            question={question}
            referenceNowMs={props.referenceNowMs}
            isSubmitting={props.submittingIds.has(question.id)}
            isFocused={props.focusAgentId !== null && question.agentId === props.focusAgentId}
            onSubmitAnswer={props.onSubmitAnswer}
            onOpenAgentConversation={props.onOpenAgentConversation}
          />
        ))}
      </div>
    </section>
  );
}

export function QuestionInboxView(props: QuestionInboxViewProps): ReactElement {
  const { locale, controller, referenceNowMs, focusAgentId } = props;
  const { snapshot } = controller;

  return (
    <section className="question-inbox-view" data-testid="question-inbox-view">
      <QuestionInboxHeader
        locale={locale}
        totalCount={snapshot.totalCount}
        isLoading={snapshot.isLoading}
        onBack={props.onBack}
        onRefresh={controller.refresh}
      />
      <QuestionInboxBanners locale={locale} controller={controller} />
      <div className="question-inbox-scroll">
        {!snapshot.hasLoaded && snapshot.isLoading ? (
          <div className="question-empty-state" data-testid="questions-loading">
            <p className="state-card-body">{t(locale, "questions.loading")}</p>
          </div>
        ) : snapshot.groups.length === 0 ? (
          <div className="question-empty-state" data-testid="questions-empty">
            <h3 className="state-card-title">{t(locale, "questions.empty_title")}</h3>
            <p className="state-card-body">{t(locale, "questions.empty_body")}</p>
          </div>
        ) : (
          <div className="question-groups-stack" data-testid="question-groups">
            {snapshot.groups.map((group) => (
              <QuestionGroupSection
                key={group.projectId ?? "__unassigned__"}
                locale={locale}
                group={group}
                referenceNowMs={referenceNowMs}
                submittingIds={snapshot.submittingIds}
                focusAgentId={focusAgentId}
                onSubmitAnswer={controller.submitAnswer}
                onOpenAgentConversation={props.onOpenAgentConversation}
              />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
