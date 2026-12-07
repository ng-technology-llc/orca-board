import { BOARD_ROOT_ELEMENT_ID, mountBoardApp } from "./mount.tsx";

export {
  boardClientContract,
  classifyApiError,
  createBoardApiClient,
  extractAlreadyResolvedStatus,
  getErrorMessageKey,
  type BoardApiClientBundle,
  type BoardApiErrorCode,
  type BoardClientContext,
  type BoardClientContract,
  type BoardContractClient,
  type BoardOrpcQueryUtils,
  type CreateBoardApiClientOptions,
} from "./api-client.ts";
export {
  OWNER_TOKEN_STORAGE_KEY,
  consumeOneTimeCodeFromLocation,
  createBrowserCredentialStore,
  extractOneTimeCodeFromHash,
  stripHashFromBrowserUrl,
  type CredentialStore,
  type LocationHistoryLike,
  type StorageLike,
} from "./auth.ts";
export {
  createBoardStore,
  type BoardConnectionState,
  type BoardEventApplyStatus,
  type BoardStore,
  type BoardStoreSnapshot,
} from "./board-store.ts";
export { BoardApp, type BoardAppProps } from "./components/BoardApp.tsx";
export {
  createConversationStore,
  type ConversationEventApplyStatus,
  type ConversationStore,
  type ConversationStoreSnapshot,
  type ConversationViewMode,
  type TrackedOutboundMessage,
} from "./conversation-store.ts";
export {
  createOrpcConversationStreamAdapter,
  startConversationEventStream,
  type ConversationEventStreamOptions,
  type ConversationStreamAdapter,
} from "./conversation-stream.ts";
export { formatStatusDuration } from "./duration.ts";
export {
  createOrpcEventStreamAdapter,
  startBoardEventStream,
  type BoardEventStreamOptions,
  type EventStreamAdapter,
} from "./event-stream.ts";
export {
  computeLineDiff,
  type DiffLine,
  type LineDiffKind,
  type LineDiffResult,
} from "./line-diff.ts";
export {
  LOCALE_STORAGE_KEY,
  detectInitialLocale,
  persistLocale,
  toggleLocale,
} from "./locale.ts";
export {
  createOwnerSendClient,
  type OwnerSendClient,
} from "./owner-send-client.ts";
export {
  createFrontGateStore,
  type FrontGateFeedbackNotice,
  type FrontGateFilterStatus,
  type FrontGateStore,
  type FrontGateStoreSnapshot,
} from "./front-gate-store.ts";
export {
  createQuestionStore,
  type QuestionFeedbackNotice,
  type QuestionStore,
  type QuestionStoreSnapshot,
} from "./question-store.ts";
export { BOARD_ROOT_ELEMENT_ID, mountBoardApp };

if (typeof document !== "undefined") {
  const rootElement = document.getElementById(BOARD_ROOT_ELEMENT_ID);
  if (rootElement !== null) {
    mountBoardApp(rootElement);
  }
}
