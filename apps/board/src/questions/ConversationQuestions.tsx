import type { AgentId } from "@orca-board/contract";
import { t, type Locale } from "@orca-board/i18n";
import type { ReactElement } from "react";
import { formatBoardApiError } from "../agents/labels.ts";
import { QuestionCard } from "./QuestionCard.tsx";
import { QuestionFeedbackBanner } from "./QuestionFeedbackBanner.tsx";
import type { QuestionsController } from "./use-questions.ts";

export interface ConversationQuestionsProps {
  readonly locale: Locale;
  readonly agentId: AgentId;
  readonly controller: QuestionsController;
  readonly referenceNowMs: number;
}

export function ConversationQuestions(
  props: ConversationQuestionsProps,
): ReactElement | null {
  const { locale, agentId, controller, referenceNowMs } = props;
  const { snapshot } = controller;
  const agentQuestions = snapshot.questions.filter((q) => q.agentId === agentId);
  const rawFeedback = snapshot.feedbackByAgent[agentId] ?? null;
  const agentFeedback =
    rawFeedback !== null && rawFeedback.agentId === agentId && rawFeedback.kind !== "answered"
      ? rawFeedback
      : null;

  if (
    agentQuestions.length === 0 &&
    agentFeedback === null &&
    snapshot.errorCode === null
  ) {
    return null;
  }

  return (
    <>
      {agentQuestions.length > 0 ? (
        <div className="conversation-questions" data-testid="conversation-questions">
          <div className="conversation-questions-inner">
            {agentQuestions.map((question) => (
              <QuestionCard
                key={question.id}
                locale={locale}
                question={question}
                referenceNowMs={referenceNowMs}
                isSubmitting={snapshot.submittingIds.has(question.id)}
                onSubmitAnswer={controller.submitAnswer}
              />
            ))}
          </div>
        </div>
      ) : null}
      {snapshot.errorCode !== null || agentFeedback !== null ? (
        <div className="conversation-question-feedback">
          {snapshot.errorCode !== null ? (
            <div className="question-inline-error" data-testid="questions-error-banner" role="alert">
              <span className="question-inline-error-text">
                {formatBoardApiError(locale, snapshot.errorCode)}
              </span>
              <button type="button" className="secondary-button" onClick={controller.refresh}>
                {t(locale, "questions.refresh_button")}
              </button>
            </div>
          ) : null}
          {agentFeedback !== null ? (
            <QuestionFeedbackBanner
              locale={locale}
              feedback={agentFeedback}
              onDismiss={() => { controller.dismissAgentFeedback(agentId); }}
            />
          ) : null}
        </div>
      ) : null}
    </>
  );
}
