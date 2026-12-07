import type { AgentId, ConversationSessionId } from "@orca-board/contract";
import { t, type Locale } from "@orca-board/i18n";
import { useLayoutEffect, useRef, useState, type ReactElement } from "react";
import type { BoardApiClientBundle } from "../api-client.ts";
import type { ConversationStoreSnapshot } from "../conversation-store.ts";
import { ConversationBlockItem } from "./ConversationBlocks.tsx";
import { TrackedOutboundBubble } from "./ConversationMessageBubbles.tsx";

export interface ConversationMessageListProps {
  readonly locale: Locale;
  readonly apiBundle: BoardApiClientBundle;
  readonly agentId: AgentId;
  readonly snapshot: ConversationStoreSnapshot;
  readonly forceScrollBottomNonce: number;
  readonly onLoadOlder: (onSettled?: (loaded: boolean) => void) => void;
  readonly onOpenSession: (sessionId: ConversationSessionId) => void;
  readonly onOpenTerminalFallback: () => void;
  readonly onUnauthorized: () => void;
  readonly onVersionMismatch: () => void;
}

const NEAR_BOTTOM_THRESHOLD_PX = 64;
const AUTO_LOAD_OLDER_THRESHOLD_PX = 80;

interface ScrollAnchorSnapshot {
  readonly scrollHeight: number;
  readonly scrollTop: number;
}

function ConversationMessageContent(props: {
  readonly locale: Locale;
  readonly apiBundle: BoardApiClientBundle;
  readonly agentId: AgentId;
  readonly snapshot: ConversationStoreSnapshot;
  readonly onOpenSession: (sessionId: ConversationSessionId) => void;
  readonly onOpenTerminalFallback: () => void;
  readonly onUnauthorized: () => void;
  readonly onVersionMismatch: () => void;
}): ReactElement {
  const { locale, snapshot } = props;
  if (snapshot.mode === "loading") {
    return (
      <p className="detail-loading-text" data-testid="conversation-loading">
        {t(locale, "conversation.loading")}
      </p>
    );
  }
  if (snapshot.mode === "empty" && snapshot.trackedMessages.length === 0) {
    return (
      <div className="conversation-empty-state" data-testid="conversation-empty">
        <h3 className="state-card-title">{t(locale, "conversation.empty_title")}</h3>
        <p className="state-card-body">{t(locale, "conversation.empty_body")}</p>
      </div>
    );
  }
  return (
    <div className="conversation-blocks" data-testid="conversation-blocks">
      {snapshot.blocks.map((block) => (
        <ConversationBlockItem
          key={block.id}
          locale={locale}
          apiBundle={props.apiBundle}
          agentId={props.agentId}
          block={block}
          resolvedDeliveryState={snapshot.deliveryByBlockId[block.id]}
          onOpenSession={props.onOpenSession}
          onOpenTerminalFallback={props.onOpenTerminalFallback}
          onUnauthorized={props.onUnauthorized}
          onVersionMismatch={props.onVersionMismatch}
        />
      ))}
      {snapshot.trackedMessages.map((msg) => (
        <TrackedOutboundBubble key={msg.messageId} locale={locale} message={msg} />
      ))}
    </div>
  );
}

function useScrollEffects(params: {
  readonly scrollRef: React.RefObject<HTMLDivElement | null>;
  readonly anchorRef: React.RefObject<ScrollAnchorSnapshot | null>;
  readonly nearBottomRef: React.RefObject<boolean>;
  readonly initialScrolledRef: React.RefObject<boolean>;
  readonly snapshot: ConversationStoreSnapshot;
  readonly forceScrollBottomNonce: number;
  readonly onUnseen: (version: number) => void;
}): void {
  const {
    scrollRef,
    anchorRef,
    nearBottomRef,
    initialScrolledRef,
    snapshot,
    forceScrollBottomNonce,
    onUnseen,
  } = params;
  const lastForceNonceRef = useRef<number>(0);
  const lastAppendVersionRef = useRef<number>(0);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el === null) return;
    if (anchorRef.current !== null) {
      const delta = el.scrollHeight - anchorRef.current.scrollHeight;
      el.scrollTop = anchorRef.current.scrollTop + Math.max(0, delta);
      anchorRef.current = null;
      return;
    }
    if (!initialScrolledRef.current && snapshot.mode === "conversation") {
      el.scrollTop = el.scrollHeight;
      initialScrolledRef.current = true;
      nearBottomRef.current = true;
    }
  }, [anchorRef, initialScrolledRef, nearBottomRef, scrollRef, snapshot.blocks, snapshot.mode]);

  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el === null) return;
    if (forceScrollBottomNonce > lastForceNonceRef.current) {
      lastForceNonceRef.current = forceScrollBottomNonce;
      lastAppendVersionRef.current = snapshot.liveAppendVersion;
      el.scrollTop = el.scrollHeight;
      nearBottomRef.current = true;
      return;
    }
    if (snapshot.liveAppendVersion <= lastAppendVersionRef.current) return;
    lastAppendVersionRef.current = snapshot.liveAppendVersion;
    if (nearBottomRef.current) el.scrollTop = el.scrollHeight;
    else onUnseen(snapshot.liveAppendVersion);
  }, [forceScrollBottomNonce, nearBottomRef, onUnseen, scrollRef, snapshot.liveAppendVersion]);
}

export function ConversationMessageList(
  props: ConversationMessageListProps,
): ReactElement {
  const { locale, snapshot, onLoadOlder } = props;
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const anchorRef = useRef<ScrollAnchorSnapshot | null>(null);
  const nearBottomRef = useRef<boolean>(true);
  const initialScrolledRef = useRef<boolean>(false);
  const [unseenVersion, setUnseenVersion] = useState<number>(0);

  useScrollEffects({
    scrollRef, anchorRef, nearBottomRef, initialScrolledRef, snapshot,
    forceScrollBottomNonce: props.forceScrollBottomNonce,
    onUnseen: setUnseenVersion,
  });

  const triggerLoadOlder = (): void => {
    const el = scrollRef.current;
    if (el !== null && anchorRef.current === null) {
      anchorRef.current = { scrollHeight: el.scrollHeight, scrollTop: el.scrollTop };
    }
    onLoadOlder((loaded) => {
      if (!loaded) anchorRef.current = null;
    });
  };
  const handleScroll = (): void => {
    const el = scrollRef.current;
    if (el === null) return;
    const isNear = el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR_BOTTOM_THRESHOLD_PX;
    nearBottomRef.current = isNear;
    if (isNear && unseenVersion !== 0) setUnseenVersion(0);
    if (el.scrollTop <= AUTO_LOAD_OLDER_THRESHOLD_PX && snapshot.hasMoreOlder && !snapshot.loadingOlder) {
      triggerLoadOlder();
    }
  };
  const hasUnseenNew = unseenVersion > 0 && unseenVersion <= snapshot.liveAppendVersion;
  return (
    <div className="conversation-scroll-wrap">
      <div ref={scrollRef} className="conversation-scroll" data-testid="conversation-scroll" onScroll={handleScroll}>
        {snapshot.hasMoreOlder ? (
          <div className="load-older-bar">
            <button type="button" className="secondary-button" data-testid="load-older-button" disabled={snapshot.loadingOlder} onClick={triggerLoadOlder}>
              {snapshot.loadingOlder ? t(locale, "conversation.loading_older") : t(locale, "conversation.load_older")}
            </button>
          </div>
        ) : null}
        <ConversationMessageContent {...props} />
      </div>
      {hasUnseenNew ? (
        <button type="button" className="jump-latest-pill" data-testid="jump-latest-button" onClick={() => {
          const el = scrollRef.current;
          if (el !== null) el.scrollTop = el.scrollHeight;
          nearBottomRef.current = true;
          setUnseenVersion(0);
        }}>
          {t(locale, "conversation.jump_to_latest")}
        </button>
      ) : null}
    </div>
  );
}
