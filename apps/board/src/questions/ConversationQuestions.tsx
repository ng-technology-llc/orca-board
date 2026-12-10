import type { AgentId } from "@orca-board/contract";
import type { Locale } from "@orca-board/i18n";
import type { ReactElement } from "react";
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

  if (agentQuestions.length === 0 && agentFeedback === null) {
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
                isFocused={false}
                onSubmitAnswer={controller.submitAnswer}
              />
            ))}
          </div>
        </div>
      ) : null}
      {agentFeedback !== null ? (
        <div className="conversation-question-feedback">
          <QuestionFeedbackBanner
            locale={locale}
            feedback={agentFeedback}
            onDismiss={() => { controller.dismissAgentFeedback(agentId); }}
          />
        </div>
      ) : null}
    </>
  );
}
