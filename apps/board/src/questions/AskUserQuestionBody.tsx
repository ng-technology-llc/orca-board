import type {
  AskUserOption,
  AskUserQuestionDetail,
  AskUserQuestionItem,
  PendingQuestion,
  SubmitQuestionAnswerPayload,
} from "@orca-board/contract";
import { t, type Locale } from "@orca-board/i18n";
import { useState, type ReactElement } from "react";
import {
  EMPTY_ASK_DRAFT,
  buildAskUserSubmitPayload,
  countUnansweredAskItems,
  toggleAskOptionInDraft,
  updateAskFreeTextInDraft,
  type AskItemDraft,
} from "./ask-user-draft.ts";

export interface AskUserQuestionBodyProps {
  readonly locale: Locale;
  readonly question: PendingQuestion;
  readonly detail: AskUserQuestionDetail;
  readonly isSubmitting: boolean;
  readonly onSubmit: (answer: SubmitQuestionAnswerPayload) => void;
}

function AskUserOptionContent(props: {
  readonly locale: Locale;
  readonly option: AskUserOption;
}): ReactElement {
  const { locale, option } = props;
  return (
    <>
      <div className="ask-option-top">
        <span className="ask-option-label">
          {t(locale, "questions.raw_text", { text: option.label })}
        </span>
        {option.recommended === true ? (
          <span className="ask-recommended-badge">
            {t(locale, "questions.ask_recommended_badge")}
          </span>
        ) : null}
      </div>
      {option.description !== undefined ? (
        <p className="ask-option-desc">
          {t(locale, "questions.raw_text", { text: option.description })}
        </p>
      ) : null}
    </>
  );
}

function AskUserOptionList(props: {
  readonly locale: Locale;
  readonly questionId: string;
  readonly item: AskUserQuestionItem;
  readonly itemIndex: number;
  readonly draft: AskItemDraft;
  readonly answerable: boolean;
  readonly disabled: boolean;
  readonly onToggleOption: (label: string) => void;
}): ReactElement | null {
  const { locale, questionId, item, itemIndex, draft, answerable, disabled } = props;
  if (item.options.length === 0) return null;

  return (
    <div className="ask-options-list">
      {item.options.map((opt, optIndex) => {
        const isRecommended = opt.recommended === true;
        if (!answerable) {
          return (
            <div
              key={opt.label}
              className={`ask-option-readonly${isRecommended ? " ask-option-readonly--recommended" : ""}`}
            >
              <AskUserOptionContent locale={locale} option={opt} />
            </div>
          );
        }
        const selected = draft.selectedLabels.includes(opt.label);
        return (
          <button
            key={opt.label}
            type="button"
            className={`ask-option-button${isRecommended ? " ask-option-button--recommended" : ""}${selected ? " ask-option-button--selected" : ""}`}
            data-testid={`ask-option-${questionId}-${String(itemIndex)}-${String(optIndex)}`}
            aria-pressed={selected}
            disabled={disabled}
            onClick={() => { props.onToggleOption(opt.label); }}
          >
            <AskUserOptionContent locale={locale} option={opt} />
          </button>
        );
      })}
    </div>
  );
}

function AskUserFreeTextBox(props: {
  readonly locale: Locale;
  readonly questionId: string;
  readonly itemIndex: number;
  readonly value: string;
  readonly disabled: boolean;
  readonly onChange: (nextText: string) => void;
}): ReactElement {
  const fieldId = `ask-freetext-${props.questionId}-${String(props.itemIndex)}`;
  return (
    <div className="ask-freetext-group">
      <label className="question-section-label" htmlFor={fieldId}>
        {t(props.locale, "questions.ask_freetext_label")}
      </label>
      <textarea
        id={fieldId}
        className="question-textarea"
        data-testid={fieldId}
        rows={2}
        value={props.value}
        disabled={props.disabled}
        placeholder={t(props.locale, "questions.ask_freetext_placeholder")}
        onChange={(e) => { props.onChange(e.currentTarget.value); }}
      />
    </div>
  );
}

function AskUserItemBlock(props: {
  readonly locale: Locale;
  readonly questionId: string;
  readonly item: AskUserQuestionItem;
  readonly itemIndex: number;
  readonly showIndex: boolean;
  readonly draft: AskItemDraft;
  readonly answerable: boolean;
  readonly disabled: boolean;
  readonly onToggleOption: (label: string) => void;
  readonly onChangeFreeText: (nextText: string) => void;
}): ReactElement {
  const { locale, questionId, item, itemIndex, draft, answerable, disabled } = props;
  return (
    <div className="ask-item-block">
      <div className="ask-item-header">
        <div className="ask-item-meta">
          {props.showIndex ? (
            <span className="ask-item-index">
              {t(locale, "questions.ask_item_index", { index: itemIndex + 1 })}
            </span>
          ) : null}
          {item.header !== undefined ? (
            <span className="ask-item-tag">
              {t(locale, "questions.raw_text", { text: item.header })}
            </span>
          ) : null}
          <span className="ask-item-mode">
            {item.multiSelect
              ? t(locale, "questions.ask_multi_hint")
              : t(locale, "questions.ask_single_hint")}
          </span>
        </div>
        <p className="ask-item-question">
          {t(locale, "questions.raw_text", { text: item.question })}
        </p>
      </div>
      <AskUserOptionList
        locale={locale} questionId={questionId} item={item} itemIndex={itemIndex}
        draft={draft} answerable={answerable} disabled={disabled}
        onToggleOption={props.onToggleOption}
      />
      {answerable && item.allowFreeText ? (
        <AskUserFreeTextBox
          locale={locale} questionId={questionId} itemIndex={itemIndex}
          value={draft.freeText} disabled={disabled} onChange={props.onChangeFreeText}
        />
      ) : null}
    </div>
  );
}

function AskUserSubmitFooter(props: {
  readonly locale: Locale;
  readonly questionId: string;
  readonly unansweredCount: number;
  readonly isSubmitting: boolean;
  readonly onSubmit: () => void;
}): ReactElement {
  return (
    <div className="ask-submit-footer">
      {props.unansweredCount > 0 ? (
        <span className="ask-incomplete-hint">
          {t(props.locale, "questions.ask_batch_incomplete", { count: props.unansweredCount })}
        </span>
      ) : null}
      <button
        type="button"
        className="primary-button"
        data-testid={`question-submit-ask-${props.questionId}`}
        disabled={props.isSubmitting || props.unansweredCount > 0}
        onClick={props.onSubmit}
      >
        {props.isSubmitting
          ? t(props.locale, "questions.submitting")
          : t(props.locale, "questions.ask_submit_button")}
      </button>
    </div>
  );
}

export function AskUserQuestionBody(props: AskUserQuestionBodyProps): ReactElement {
  const { locale, question, detail, isSubmitting, onSubmit } = props;
  const [drafts, setDrafts] = useState<Readonly<Record<number, AskItemDraft>>>({});
  const unansweredCount = countUnansweredAskItems(detail.items, drafts);

  return (
    <div className="question-body">
      <div className="ask-items-stack">
        {detail.items.map((item, idx) => (
          <AskUserItemBlock
            key={item.question}
            locale={locale} questionId={question.id} item={item} itemIndex={idx}
            showIndex={detail.items.length > 1} draft={drafts[idx] ?? EMPTY_ASK_DRAFT}
            answerable={question.answerableOnBoard} disabled={isSubmitting}
            onToggleOption={(label) => {
              setDrafts((prev) => ({ ...prev, [idx]: toggleAskOptionInDraft(prev[idx] ?? EMPTY_ASK_DRAFT, label, item.multiSelect) }));
            }}
            onChangeFreeText={(nextText) => {
              setDrafts((prev) => ({ ...prev, [idx]: updateAskFreeTextInDraft(prev[idx] ?? EMPTY_ASK_DRAFT, nextText, item.multiSelect) }));
            }}
          />
        ))}
      </div>
      {question.answerableOnBoard ? (
        <AskUserSubmitFooter
          locale={locale} questionId={question.id} unansweredCount={unansweredCount}
          isSubmitting={isSubmitting}
          onSubmit={() => {
            const payload = buildAskUserSubmitPayload(detail.items, drafts);
            if (payload !== null) onSubmit(payload);
          }}
        />
      ) : null}
    </div>
  );
}
