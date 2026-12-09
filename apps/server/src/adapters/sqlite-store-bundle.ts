import type { FrontGateStoragePort } from "./front-gate/outbound-types.ts";
import { SqliteFrontGatePushedCommitsRepo } from "./front-gate/sqlite-front-gate-pushed-commits.ts";
import { SqliteFrontGateRepo } from "./front-gate/sqlite-front-gate-store.ts";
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
  readonly frontGateStore: FrontGateStoragePort;
}

/**
 * Composition-root-only SQLite storage assembly entry (ADR 0022).
 *
 * Opens a single `DatabaseSync` connection and wires `store.hub`, `stateWriter`,
 * and `frontGateStore` on the same connection while keeping privileged hub and
 * front-gate write capabilities off public `StoragePort`.
 */
export function createSqliteStoreBundle(
  options: CreateSqliteStoreOptions,
): SqliteStoreBundle {
  const opened = openMigratedSqliteDb(options);
  const { hubStore, stateWriter } = createSqliteHubBundle(opened.db);
  const pushedCommits = new SqliteFrontGatePushedCommitsRepo(opened.db);
  const frontGateStore = new SqliteFrontGateRepo(opened.db, pushedCommits);
  return {
    store: new SqliteStorage({ ...opened, hub: hubStore }),
    stateWriter,
    frontGateStore,
  };
}
