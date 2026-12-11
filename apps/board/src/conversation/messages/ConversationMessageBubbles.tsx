import type {
  AgentId,
  AssistantReplyBlock,
  ConversationSessionId,
  MessageDeliveryState,
  OutputRefId,
  OwnerMessageBlock,
} from "@orca-board/contract";
import { t, type Locale } from "@orca-board/i18n";
import type { ReactElement } from "react";
import type { BoardApiClientBundle } from "../../shared/api-client.ts";
import type { ComposerQuote } from "../composer/composer-quote-format.ts";
import type { TrackedOutboundMessage } from "../session/conversation-store.ts";
import { formatDeliveryStateLabel } from "../../agents/labels.ts";
import { TruncatedOutputLoader } from "./TruncatedOutputLoader.tsx";

export interface BlockLoaderContext {
  readonly locale: Locale;
  readonly apiBundle: BoardApiClientBundle;
  readonly agentId: AgentId;
  readonly onUnauthorized: () => void;
  readonly onVersionMismatch: () => void;
}

export function OptionalTruncatedLoader(props: {
  readonly ctx: BlockLoaderContext;
  readonly sessionId: ConversationSessionId;
  readonly truncated: boolean;
  readonly outputId: OutputRefId | null;
}): ReactElement | null {
  if (!props.truncated || props.outputId === null) return null;
  return (
    <TruncatedOutputLoader
      locale={props.ctx.locale}
      apiBundle={props.ctx.apiBundle}
      agentId={props.ctx.agentId}
      sessionId={props.sessionId}
      outputId={props.outputId}
      onUnauthorized={props.ctx.onUnauthorized}
      onVersionMismatch={props.ctx.onVersionMismatch}
    />
  );
}

interface FormattedSegment {
  readonly kind: "text" | "code";
  readonly content: string;
}

function splitCodeFences(text: string): readonly FormattedSegment[] {
  const segments: FormattedSegment[] = [];
  const fenceRegex = /```[^\n]*\n([\s\S]*?)```/gu;
  let lastIndex = 0;
  for (const match of text.matchAll(fenceRegex)) {
    const start = match.index;
    if (start > lastIndex) {
      segments.push({ kind: "text", content: text.slice(lastIndex, start) });
    }
    segments.push({ kind: "code", content: match[1] ?? "" });
    lastIndex = start + match[0].length;
  }
  if (lastIndex < text.length || segments.length === 0) {
    segments.push({ kind: "text", content: text.slice(lastIndex) });
  }
  return segments;
}

function RichMessageText(props: {
  readonly locale: Locale;
  readonly text: string;
}): ReactElement {
  const segments = splitCodeFences(props.text);
  return (
    <div className="message-text-content">
      {segments.map((seg, idx) =>
        seg.kind === "code" ? (
          <pre key={`${String(idx)}-code`} className="message-code-block">
            <code>{t(props.locale, "conversation.raw_text", { text: seg.content })}</code>
          </pre>
        ) : (
          <p key={`${String(idx)}-text`} className="message-paragraph">
            {t(props.locale, "conversation.raw_text", { text: seg.content })}
          </p>
        ),
      )}
    </div>
  );
}

function OwnerMessageFooter(props: {
  readonly locale: Locale;
  readonly id: string;
  readonly loadedSkill: string | undefined;
  readonly imageCount: number;
  readonly delivery: MessageDeliveryState | undefined;
  readonly isLastOwnerMessage: boolean;
}): ReactElement | null {
  const { locale, id, loadedSkill, imageCount, delivery, isLastOwnerMessage } = props;
  if (loadedSkill === undefined && imageCount === 0 && delivery === undefined) return null;
  return (
    <div className="chat-message-footer">
      {loadedSkill !== undefined ? (
        <span className="chat-loaded-skill" data-testid={`loaded-skill-${id}`}>
          {t(locale, "conversation.loaded_skill", { skill: loadedSkill })}
        </span>
      ) : null}
      {imageCount > 0 ? (
        <span className="chat-image-count">
          {t(locale, "conversation.owner_image_count", { count: imageCount })}
        </span>
      ) : null}
      {delivery !== undefined ? (
        <span
          className={`delivery-badge delivery-badge--${delivery}${isLastOwnerMessage ? " delivery-badge--latest" : ""}`}
          data-testid={`delivery-badge-${id}`}
        >
          {formatDeliveryStateLabel(locale, delivery)}
        </span>
      ) : null}
    </div>
  );
}

export function OwnerMessageView(
  props: BlockLoaderContext & {
    readonly block: OwnerMessageBlock;
    readonly resolvedDeliveryState: MessageDeliveryState | undefined;
    readonly isLastOwnerMessage: boolean;
  },
): ReactElement {
  const { locale, block, resolvedDeliveryState, isLastOwnerMessage } = props;
  const delivery = resolvedDeliveryState ?? block.deliveryState;
  return (
    <article className="chat-message chat-message--owner" data-testid={`block-owner-${block.id}`}>
      <span className="chat-role-label sr-only">{t(locale, "conversation.role_owner")}</span>
      <div className="chat-owner-bubble">
        {block.text.length > 0 ? (
          <p className="message-paragraph">{t(locale, "conversation.raw_text", { text: block.text })}</p>
        ) : null}
        <OptionalTruncatedLoader ctx={props} sessionId={block.sessionId} truncated={block.truncated} outputId={block.outputId} />
      </div>
      <OwnerMessageFooter
        locale={locale}
        id={block.id}
        loadedSkill={block.loadedSkill}
        imageCount={block.imageCount}
        delivery={delivery}
        isLastOwnerMessage={isLastOwnerMessage}
      />
    </article>
  );
}

export function TrackedOutboundBubble(props: {
  readonly locale: Locale;
  readonly message: TrackedOutboundMessage;
  readonly isLastOwnerMessage: boolean;
}): ReactElement {
  const { locale, message, isLastOwnerMessage } = props;
  return (
    <article className="chat-message chat-message--owner" data-testid={`outbound-msg-${message.messageId}`}>
      <span className="chat-role-label sr-only">{t(locale, "conversation.role_owner")}</span>
      <div className="chat-owner-bubble">
        {message.text.length > 0 ? (
          <p className="message-paragraph">{t(locale, "conversation.raw_text", { text: message.text })}</p>
        ) : null}
      </div>
      <OwnerMessageFooter
        locale={locale}
        id={message.messageId}
        loadedSkill={undefined}
        imageCount={message.imageCount}
        delivery={message.deliveryState}
        isLastOwnerMessage={isLastOwnerMessage}
      />
    </article>
  );
}

export function AssistantReplyView(
  props: BlockLoaderContext & {
    readonly block: AssistantReplyBlock;
    readonly onQuote?: (quote: ComposerQuote) => void;
  },
): ReactElement {
  const { locale, block, onQuote } = props;
  return (
    <article
      className={`chat-message chat-message--assistant${block.isError ? " chat-message--error" : ""}`}
      data-testid={`block-assistant-${block.id}`}
      data-quote-reply={onQuote !== undefined ? "true" : undefined}
    >
      <span className="chat-role-label sr-only">{t(locale, "conversation.role_assistant")}</span>
      <div className="chat-assistant-body">
        {block.truncated ? (
          <div className="chat-message-flags">
            <span className="truncated-pill">{t(locale, "conversation.truncated_badge")}</span>
          </div>
        ) : null}
        <RichMessageText locale={locale} text={block.text} />
        <OptionalTruncatedLoader ctx={props} sessionId={block.sessionId} truncated={block.truncated} outputId={block.outputId} />
      </div>
    </article>
  );
}
