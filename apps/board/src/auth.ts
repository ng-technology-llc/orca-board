export interface CredentialStore {
  read(): string | null;
  write(token: string): void;
  clear(): void;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface LocationHistoryLike {
  readonly location: {
    readonly pathname: string;
    readonly search: string;
    readonly hash: string;
  };
  readonly history: {
    replaceState(data: unknown, unused: string, url?: string | URL | null): void;
  };
  readonly addEventListener?: (
    type: "hashchange",
    listener: () => void,
  ) => void;
  readonly removeEventListener?: (
    type: "hashchange",
    listener: () => void,
  ) => void;
}

export const OWNER_TOKEN_STORAGE_KEY = "orca-board.owner-token";

export function createBrowserCredentialStore(
  storage: StorageLike | null = typeof window !== "undefined"
    ? window.localStorage
    : null,
): CredentialStore {
  return {
    read(): string | null {
      if (storage === null) {
        return null;
      }
      const raw = storage.getItem(OWNER_TOKEN_STORAGE_KEY);
      if (raw === null) {
        return null;
      }
      const trimmed = raw.trim();
      return trimmed.length > 0 ? trimmed : null;
    },
    write(token: string): void {
      if (storage !== null) {
        storage.setItem(OWNER_TOKEN_STORAGE_KEY, token);
      }
    },
    clear(): void {
      if (storage !== null) {
        storage.removeItem(OWNER_TOKEN_STORAGE_KEY);
      }
    },
  };
}

export function extractOneTimeCodeFromHash(hash: string): string | null {
  const normalized = hash.startsWith("#") ? hash.slice(1) : hash;
  if (normalized.length === 0) {
    return null;
  }
  const params = new URLSearchParams(normalized);
  const code = params.get("code")?.trim() ?? "";
  return code.length > 0 ? code : null;
}

export function stripHashFromBrowserUrl(win: LocationHistoryLike): void {
  if (win.location.hash.length === 0) {
    return;
  }
  const cleanUrl = `${win.location.pathname}${win.location.search}`;
  win.history.replaceState(null, "", cleanUrl);
}

export function consumeOneTimeCodeFromLocation(
  win: LocationHistoryLike,
): string | null {
  const code = extractOneTimeCodeFromHash(win.location.hash);
  if (code !== null) {
    stripHashFromBrowserUrl(win);
  }
  return code;
}
