/**
 * Single source of truth for ADR 0022 capability-boundary files, required exports,
 * and forbidden public re-exports.
 *
 * Consumed by:
 * - `tools/hub-boundary/depcruise-rules.ts` (imported by `.dependency-cruiser.mjs`)
 * - `tools/check-hub-boundary.ts` (existence check, export check, anchor check)
 */

export const HUB_BOUNDARY_FILES = {
  // Composition root
  serverIndex: "apps/server/src/index.ts",

  // child_process allowlist
  herdrConnection: "apps/server/src/adapters/herdr-connection.ts",
  processTree: "apps/server/src/adapters/process-tree.ts",
  projectResolver: "apps/server/src/adapters/project-resolver.ts",
  cliOpenCommand: "apps/cli/src/open-command.ts",
  cliServeCommand: "apps/cli/src/serve-command.ts",
  cliServicePlatform: "apps/cli/src/service-platform.ts",
  cliTailscaleSchemas: "apps/cli/src/tailscale-schemas.ts",
  cliPracticeFixture: "apps/cli/src/practice/fixture.ts",
  cliPracticeHcDriver: "apps/cli/src/practice/hc-driver.ts",
  cliPracticeBin: "apps/cli/src/practice-bin.ts",

  // node:sqlite allowlist & storage assembly
  sqliteAuthEvents: "apps/server/src/adapters/sqlite-auth-events.ts",
  sqliteConversationSessions: "apps/server/src/adapters/sqlite-conversation-sessions.ts",
  sqliteHubEventsRepo: "apps/server/src/adapters/sqlite-hub-events-repo.ts",
  sqliteHubStateWriter: "apps/server/src/adapters/sqlite-hub-state-writer.ts",
  sqliteHubStore: "apps/server/src/adapters/sqlite-hub-store.ts",
  sqliteHubTx: "apps/server/src/adapters/sqlite-hub-tx.ts",
  sqliteMigrations: "apps/server/src/adapters/sqlite-migrations.ts",
  sqliteStorageCore: "apps/server/src/adapters/sqlite-storage-core.ts",
  sqliteHubSchema: "apps/server/src/adapters/sqlite-hub-schema.ts",
  sqliteStore: "apps/server/src/adapters/sqlite-store.ts",
  sqliteStoreBundle: "apps/server/src/adapters/sqlite-store-bundle.ts",
  sqliteHubTypes: "apps/server/src/adapters/sqlite-hub-types.ts",
  sqliteTypes: "apps/server/src/adapters/sqlite-types.ts",

  // herdr connection & dispatch
  herdrActions: "apps/server/src/adapters/herdr-actions.ts",
  herdrClient: "apps/server/src/adapters/herdr-client.ts",
  herdrTypes: "apps/server/src/adapters/herdr-types.ts",
  herdrDispatch: "apps/server/src/adapters/herdr-dispatch.ts",

  // Owner exits & dedicated routes
  ownerSendService: "apps/server/src/service/owner-send-service.ts",
  agentLaunchService: "apps/server/src/service/agent-launch-service.ts",
  ownerSendRoute: "apps/server/src/api/owner-send-route.ts",
  ownerLaunchRoute: "apps/server/src/api/owner-launch-route.ts",
  orpcRouter: "apps/server/src/api/orpc-router.ts",
  httpApp: "apps/server/src/api/http-app.ts",

  // Hub entries & simulation harness
  hubIndex: "apps/server/src/service/hub/index.ts",
  hubService: "apps/server/src/service/hub/hub-service.ts",
  hubProcessorIndex: "apps/server/src/service/hub/processor/index.ts",
  hubRuntimeIndex: "apps/server/src/service/hub/runtime/index.ts",
  hubSimCrashStore: "apps/server/src/service/hub/hub-sim-crash-store.ts",
  hubSimDriver: "apps/server/src/service/hub/hub-sim-driver.ts",
  hubSimEnv: "apps/server/src/service/hub/hub-sim-env.ts",

  // Board clients
  boardApiClient: "apps/board/src/api-client.ts",
  boardOwnerSendClient: "apps/board/src/owner-send-client.ts",

  // Named test files in allowlists
  sqliteHubStateWriterTest: "apps/server/src/adapters/sqlite-hub-state-writer.test.ts",
  sqliteStoreTest: "apps/server/src/adapters/sqlite-store.test.ts",
  sqliteStoreBundleTest: "apps/server/src/adapters/sqlite-store-bundle.test.ts",
  hubSimCrashStoreTest: "apps/server/src/service/hub/hub-sim-crash-store.test.ts",
} as const;

export const HUB_BOUNDARY_DIRECTORIES = [
  "apps/server/src/service/hub",
  "apps/server/src/service/hub/processor",
  "apps/server/src/service/hub/runtime",
  "apps/cli/src/practice",
] as const;

export interface RequiredFileExports {
  readonly file: string;
  readonly exports: readonly string[];
  readonly forbiddenExports?: readonly string[];
}

export const HUB_BOUNDARY_REQUIRED_EXPORTS: readonly RequiredFileExports[] = [
  {
    file: HUB_BOUNDARY_FILES.herdrConnection,
    exports: ["openHerdrConnection", "openHerdrDispatchConnection", "HerdrDispatchDeniedError"],
  },
  {
    file: HUB_BOUNDARY_FILES.herdrDispatch,
    exports: ["HerdrDispatchPort", "createHerdrDispatch", "createDeniedHerdrDispatch"],
  },
  {
    file: HUB_BOUNDARY_FILES.herdrTypes,
    exports: ["HerdrClientPort"],
  },
  {
    file: HUB_BOUNDARY_FILES.herdrActions,
    exports: ["assertRemoteExecCommandAllowed", "RemoteExecCommandDeniedError"],
  },
  {
    file: HUB_BOUNDARY_FILES.sqliteHubStateWriter,
    exports: ["HubStateWritePort", "SqliteHubStateWriter", "HubEntityAlreadyExistsError"],
  },
  {
    file: HUB_BOUNDARY_FILES.sqliteHubStore,
    exports: ["createSqliteHubBundle", "SqliteHubRepo"],
  },
  {
    file: HUB_BOUNDARY_FILES.sqliteStoreBundle,
    exports: ["createSqliteStoreBundle", "SqliteStoreBundle"],
  },
  {
    file: HUB_BOUNDARY_FILES.sqliteStore,
    exports: ["createSqliteStore"],
    forbiddenExports: ["createSqliteStoreBundle", "openMigratedSqliteDb", "HubStateWritePort"],
  },
  {
    file: HUB_BOUNDARY_FILES.sqliteStorageCore,
    exports: ["openMigratedSqliteDb", "SqliteStorage"],
  },
  {
    file: HUB_BOUNDARY_FILES.sqliteHubSchema,
    exports: ["MIGRATION_V4_HUB_SQL"],
  },
  {
    file: HUB_BOUNDARY_FILES.sqliteHubTypes,
    exports: ["HubStoragePort"],
  },
  {
    file: HUB_BOUNDARY_FILES.sqliteTypes,
    exports: ["StoragePort"],
  },
  {
    file: HUB_BOUNDARY_FILES.ownerSendService,
    exports: ["createOwnerSendService", "OwnerSendService"],
  },
  {
    file: HUB_BOUNDARY_FILES.agentLaunchService,
    exports: ["createAgentLaunchService", "AgentLaunchService"],
  },
  {
    file: HUB_BOUNDARY_FILES.ownerSendRoute,
    exports: ["createOwnerSendRouteHandler"],
  },
  {
    file: HUB_BOUNDARY_FILES.ownerLaunchRoute,
    exports: ["createOwnerLaunchRouteHandler"],
  },
  {
    file: HUB_BOUNDARY_FILES.hubIndex,
    exports: ["createHubService", "HubRoleRuntimePort"],
    forbiddenExports: [
      "HubRoleRuntimeCapabilities",
      "HubRoleRuntimeFactory",
      "HubStateWritePort",
      "runHubProcessingLoopSync",
      "commitReconcileBaselineInTx",
      "tripRoleSlotInTx",
    ],
  },
  {
    file: HUB_BOUNDARY_FILES.hubProcessorIndex,
    exports: [
      "HubStateWritePort",
      "runHubProcessingLoopSync",
      "commitReconcileBaselineInTx",
      "tripRoleSlotInTx",
    ],
  },
  {
    file: HUB_BOUNDARY_FILES.hubRuntimeIndex,
    exports: ["HubRoleRuntimeCapabilities", "HubRoleRuntimeFactory"],
  },
  {
    file: HUB_BOUNDARY_FILES.hubSimCrashStore,
    exports: ["wrapHubStoreWithCrashHook", "CommitCrashController"],
  },
  {
    file: HUB_BOUNDARY_FILES.boardApiClient,
    exports: ["createBoardApiClient", "BoardApiClientBundle", "BoardContractClient"],
    forbiddenExports: ["createOwnerSendClient", "OwnerSendClient"],
  },
  {
    file: HUB_BOUNDARY_FILES.boardOwnerSendClient,
    exports: ["createOwnerSendClient", "OwnerSendClient"],
  },
];

export const ALL_MANIFEST_FILES: readonly string[] = Object.values(HUB_BOUNDARY_FILES);
