import type { DatabaseSync } from "node:sqlite";
import type { FrontGateStoragePort } from "./front-gate/outbound-types.ts";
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
  const frontGateStore = new SqliteFrontGateRepo(opened.db);
  return {
    store: new SqliteStorage({ ...opened, hub: hubStore }),
    stateWriter,
    frontGateStore,
  };
}

/**
 * Wraps an already-migrated in-memory SQLite connection (used by deterministic
 * crash-recovery simulations to rebuild all repos after cloning DB bytes).
 */
export function createSqliteStoreBundleFromDb(db: DatabaseSync): SqliteStoreBundle {
  const { hubStore, stateWriter } = createSqliteHubBundle(db);
  const frontGateStore = new SqliteFrontGateRepo(db);
  return {
    store: new SqliteStorage({
      db,
      isMemory: true,
      migrationResult: { fromVersion: 8, toVersion: 8, appliedVersions: [], backupPath: null },
      hub: hubStore,
    }),
    stateWriter,
    frontGateStore,
  };
}
