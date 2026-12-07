import { SqliteHubRepo } from "./sqlite-hub-store.ts";
import {
  SqliteStorage,
  openMigratedSqliteDb,
  type CreateSqliteStoreOptions,
} from "./sqlite-storage-core.ts";
import type {
  AuthenticatedCredential,
  CredentialOrigin,
  DurableBoardEvent,
  DurableBoardEventDraft,
  StoragePort,
  StoredAgentRecord,
  StoredConversationSession,
} from "./sqlite-types.ts";

export type {
  AuthenticatedCredential,
  CreateSqliteStoreOptions,
  CredentialOrigin,
  DurableBoardEvent,
  DurableBoardEventDraft,
  StoragePort,
  StoredAgentRecord,
  StoredConversationSession,
};

export function createSqliteStore(options: CreateSqliteStoreOptions): StoragePort {
  const opened = openMigratedSqliteDb(options);
  return new SqliteStorage({ ...opened, hub: new SqliteHubRepo(opened.db) });
}
