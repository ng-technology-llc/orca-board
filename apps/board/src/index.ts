import { BOARD_ROOT_ELEMENT_ID, mountBoardApp } from "./mount.tsx";

export {
  classifyApiError,
  createBoardApiClient,
  getErrorMessageKey,
  type BoardApiClientBundle,
  type BoardApiErrorCode,
  type BoardClientContext,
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
export { formatStatusDuration } from "./duration.ts";
export {
  createOrpcEventStreamAdapter,
  startBoardEventStream,
  type BoardEventStreamOptions,
  type EventStreamAdapter,
} from "./event-stream.ts";
export {
  LOCALE_STORAGE_KEY,
  detectInitialLocale,
  persistLocale,
  toggleLocale,
} from "./locale.ts";
export { BOARD_ROOT_ELEMENT_ID, mountBoardApp };

if (typeof document !== "undefined") {
  const rootElement = document.getElementById(BOARD_ROOT_ELEMENT_ID);
  if (rootElement !== null) {
    mountBoardApp(rootElement);
  }
}
