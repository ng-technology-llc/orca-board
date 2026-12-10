import type { FrontGateStoragePort } from "./front-gate/outbound-types.ts";
import { SqliteFrontGatePushedCommitsRepo } from "./front-gate/sqlite-front-gate-pushed-commits.ts";
import { SqliteFrontGateRepo } from "./front-gate/sqlite-front-gate-store.ts";
import {
  SqliteStorage,
  openMigratedSqliteDb,
  type CreateSqliteStoreOptions,
} from "./sqlite-storage-core.ts";
import type { StoragePort } from "./sqlite-types.ts";

export interface SqliteStoreBundle {
  readonly store: StoragePort;
  readonly frontGateStore: FrontGateStoragePort;
}

/**
 * Composition-root SQLite storage assembly entry.
 *
 * Opens a single `DatabaseSync` connection and wires `store` and
 * `frontGateStore` on the same connection.
 */
export function createSqliteStoreBundle(
  options: CreateSqliteStoreOptions,
): SqliteStoreBundle {
  const opened = openMigratedSqliteDb(options);
  const pushedCommits = new SqliteFrontGatePushedCommitsRepo(opened.db);
  const frontGateStore = new SqliteFrontGateRepo(opened.db, pushedCommits);
  return {
    store: new SqliteStorage(opened),
    frontGateStore,
  };
}
