import { createSqliteHubBundle } from "./sqlite-hub-store.ts";
import {
  SqliteStorage,
  openMigratedSqliteDb,
  type CreateSqliteStoreOptions,
} from "./sqlite-storage-core.ts";
import type { StoragePort } from "./sqlite-types.ts";

export interface SqliteStoreBundle {
  readonly store: StoragePort;
  readonly stateWriter: ReturnType<typeof createSqliteHubBundle>["stateWriter"];
}

/**
 * Composition-root-only SQLite storage assembly entry (ADR 0022).
 *
 * Opens a single `DatabaseSync` connection and wires `store.hub` together with
 * `stateWriter` through one `createSqliteHubBundle(db)` call so both share the
 * exact same `SqliteHubTxRunner`. Public business modules must continue
 * importing `sqlite-store.ts` (`StoragePort` only).
 */
export function createSqliteStoreBundle(
  options: CreateSqliteStoreOptions,
): SqliteStoreBundle {
  const opened = openMigratedSqliteDb(options);
  const { hubStore, stateWriter } = createSqliteHubBundle(opened.db);
  return {
    store: new SqliteStorage({ ...opened, hub: hubStore }),
    stateWriter,
  };
}
