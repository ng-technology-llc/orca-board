import { HUB_BOUNDARY_FILES as F } from "./manifest.ts";

export interface DepInjectionCase {
  readonly rule: string;
  readonly files: Readonly<Record<string, string>>;
}

export const PRIMITIVE_AND_STORAGE_CASES: readonly DepInjectionCase[] = [
  {
    rule: "hub-boundary-child-process-allowlist",
    files: {
      "apps/server/src/service/bad-cp.ts":
        'export async function bad() { return import("node:child_process"); }\n',
    },
  },
  {
    rule: "hub-boundary-node-http-allowlist",
    files: {
      "apps/server/src/service/bad-https.ts":
        'import { request } from "node:https"; export const x = request;\n',
    },
  },
  {
    rule: "hub-boundary-sqlite-allowlist",
    files: {
      "apps/server/src/service/bad-sql.ts":
        'import { DatabaseSync } from "node:sqlite"; export const x = DatabaseSync;\n',
    },
  },
  {
    rule: "hub-boundary-sqlite-storage-core-allowlist",
    files: {
      [F.sqliteStorageCore]: "export const openMigratedSqliteDb = 1;\n",
      "apps/server/src/service/bad-core.ts":
        'import { openMigratedSqliteDb } from "../adapters/sqlite-storage-core.ts"; export const x = openMigratedSqliteDb;\n',
    },
  },
  {
    rule: "hub-boundary-sqlite-hub-schema-allowlist",
    files: {
      [F.sqliteHubSchema]: 'export const MIGRATION_V4_HUB_SQL = "";\n',
      "apps/server/src/adapters/sqlite-hub-store.ts":
        'export { MIGRATION_V4_HUB_SQL } from "./sqlite-hub-schema.ts";\n',
    },
  },
  {
    rule: "hub-boundary-sqlite-hub-state-migrations-allowlist",
    files: {
      [F.sqliteHubStateMigrations]:
        'export const MIGRATION_V9_HUB_SUB_TASKS_ADD_DESIRED_ACTION_SQL = "ALTER TABLE hub_sub_tasks ADD COLUMN desired_action TEXT";\n',
      "apps/server/src/adapters/sqlite-hub-store.ts":
        'export { MIGRATION_V9_HUB_SUB_TASKS_ADD_DESIRED_ACTION_SQL } from "./sqlite/sqlite-hub-state-migrations.ts";\n',
    },
  },
  {
    rule: "hub-boundary-herdr-connection-allowlist",
    files: {
      [F.herdrConnection]: "export const openHerdrDispatchConnection = 1;\n",
      "apps/server/src/service/bad-conn.ts":
        'import { openHerdrDispatchConnection } from "../adapters/herdr-connection.ts"; export const x = openHerdrDispatchConnection;\n',
    },
  },
  {
    rule: "hub-boundary-store-bundle-allowlist",
    files: {
      [F.sqliteStoreBundle]: "export const createSqliteStoreBundle = 1;\n",
      "apps/server/src/service/bad-bundle.ts":
        'import { createSqliteStoreBundle } from "../adapters/sqlite-store-bundle.ts"; export const x = createSqliteStoreBundle;\n',
    },
  },
  {
    rule: "hub-boundary-hub-store-factory-allowlist",
    files: {
      [F.sqliteHubStore]: "export const createSqliteHubBundle = 1;\n",
      "apps/server/src/service/bad-hub-factory.ts":
        'import { createSqliteHubBundle } from "../adapters/sqlite-hub-store.ts"; export const x = createSqliteHubBundle;\n',
    },
  },
];

export const DISPATCH_AND_EXIT_CASES: readonly DepInjectionCase[] = [
  {
    rule: "hub-boundary-herdr-dispatch-allowlist",
    files: {
      [F.herdrDispatch]: "export const createHerdrDispatch = 1;\n",
      "apps/server/src/service/fake/owner-send-service.ts":
        'import { createHerdrDispatch } from "../../adapters/herdr-dispatch.ts"; export const x = createHerdrDispatch;\n',
    },
  },
  {
    rule: "hub-boundary-owner-send-exit-allowlist",
    files: {
      [F.ownerSendService]: "export const createOwnerSendService = 1;\n",
      "apps/server/src/service/question-service.ts":
        'import { createOwnerSendService } from "./owner-send-service.ts"; export const x = createOwnerSendService;\n',
    },
  },
  {
    rule: "hub-boundary-owner-launch-exit-allowlist",
    files: {
      [F.agentLaunchService]: "export const createAgentLaunchService = 1;\n",
      "apps/server/src/api/owner-send-route.ts":
        'import { createAgentLaunchService } from "../service/agent-launch-service.ts"; export const x = createAgentLaunchService;\n',
    },
  },
  {
    rule: "hub-boundary-owner-role-spawn-exit-allowlist",
    files: {
      "apps/server/src/service/owner-role-spawn-service.ts": "export const spawnRole = 1;\n",
      "apps/server/src/service/question-service.ts":
        'import { spawnRole } from "./owner-role-spawn-service.ts"; export const x = spawnRole;\n',
    },
  },
  {
    rule: "hub-boundary-owner-routes-allowlist",
    files: {
      [F.ownerSendRoute]: "export const createOwnerSendRouteHandler = 1;\n",
      [F.httpApp]:
        'import { createOwnerSendRouteHandler } from "./owner-send-route.ts"; export const x = createOwnerSendRouteHandler;\n',
    },
  },
  {
    rule: "hub-boundary-server-assembly-allowlist",
    files: {
      "apps/server/src/front-gate-assembly.ts": "export const assembleFrontGateService = 1;\n",
      "apps/server/src/service/board-service.ts":
        'import { assembleFrontGateService } from "../front-gate-assembly.ts"; export const x = assembleFrontGateService;\n',
    },
  },
  {
    rule: "hub-boundary-state-writer-allowlist",
    files: {
      [F.sqliteHubStateWriter]: "export const SqliteHubStateWriter = 1;\n",
      "apps/server/src/service/hub/hub-reconciler.ts":
        'import { SqliteHubStateWriter } from "../../adapters/sqlite-hub-state-writer.ts"; export const x = SqliteHubStateWriter;\n',
    },
  },
];

export const HUB_CLI_BOARD_AND_FRONT_GATE_CASES: readonly DepInjectionCase[] = [
  {
    rule: "hub-boundary-hub-internal-no-external-import",
    files: {
      "apps/server/src/service/hub/hub-executor.ts": "export const runExec = 1;\n",
      "apps/server/src/service/board-service.ts":
        'import { runExec } from "./hub/hub-executor.ts"; export const x = runExec;\n',
    },
  },
  {
    rule: "hub-boundary-hub-processor-internal-allowlist",
    files: {
      "apps/server/src/service/hub/processor/hub-processor-state.ts": "export const writeState = 1;\n",
      "apps/server/src/service/hub/hub-executor.ts":
        'import { writeState } from "./processor/hub-processor-state.ts"; export const x = writeState;\n',
    },
  },
  {
    rule: "hub-boundary-hub-processor-entry-allowlist",
    files: {
      [F.hubProcessorIndex]: "export const runHubProcessingLoopSync = 1;\n",
      "apps/server/src/service/hub/hub-reconciler.ts":
        'import { runHubProcessingLoopSync } from "./processor/index.ts"; export const x = runHubProcessingLoopSync;\n',
    },
  },
  {
    rule: "hub-boundary-hub-runtime-entry-allowlist",
    files: {
      [F.hubRuntimeIndex]: "export type HubRoleRuntimeFactory = () => void;\n",
      [F.hubIndex]: 'export type { HubRoleRuntimeFactory } from "./runtime/index.ts";\n',
    },
  },
  {
    rule: "hub-boundary-hub-runtime-internal-allowlist",
    files: {
      "apps/server/src/service/hub/runtime/role-launcher.ts": "export const launch = 1;\n",
      "apps/server/src/service/hub/hub-reconciler.ts":
        'import { launch } from "./runtime/role-launcher.ts"; export const x = launch;\n',
    },
  },
  {
    rule: "hub-boundary-hub-sim-no-prod-import",
    files: {
      [F.hubSimEnv]: "export const createClonedMigratedDb = 1;\n",
      "apps/server/src/service/hub/hub-executor.ts":
        'import { createClonedMigratedDb } from "./hub-sim-env.ts"; export const x = createClonedMigratedDb;\n',
    },
  },
  {
    rule: "hub-boundary-cli-no-practice-import",
    files: {
      [F.cliPracticeHcDriver]: "export const createDefaultHcDriver = 1;\n",
      "apps/cli/src/agents/run-command.ts":
        'import { createDefaultHcDriver } from "../practice/hc-driver.ts"; export const x = createDefaultHcDriver;\n',
    },
  },
  {
    rule: "hub-boundary-cli-run-exit-allowlist",
    files: {
      [F.cliRunCommand]: "export const executeRunCommand = 1;\n",
      "apps/cli/src/pairing/device-command.ts":
        'import { executeRunCommand } from "../agents/run-command.ts"; export const x = executeRunCommand;\n',
    },
  },
  {
    rule: "hub-boundary-cli-no-internal-index-import",
    files: {
      [F.cliIndex]: "export const executeRunCommand = 1;\n",
      "apps/cli/src/pairing/device-command.ts":
        'import { executeRunCommand } from "../index.ts"; export const x = executeRunCommand;\n',
    },
  },
  {
    rule: "hub-boundary-board-owner-send-allowlist",
    files: {
      [F.boardOwnerSendClient]: "export const createOwnerSendClient = 1;\n",
      "apps/board/src/questions/use-questions.ts":
        'import { createOwnerSendClient } from "../conversation/composer/owner-send-client.ts"; export const x = createOwnerSendClient;\n',
    },
  },
  {
    rule: "hub-boundary-board-no-internal-index-import",
    files: {
      [F.boardIndex]: "export const createOwnerSendClient = 1;\n",
      "apps/board/src/questions/use-questions.ts":
        'import { createOwnerSendClient } from "../index.ts"; export const x = createOwnerSendClient;\n',
    },
  },
  {
    rule: "hub-boundary-front-gate-adapters-allowlist",
    files: {
      "apps/server/src/adapters/front-gate/github-cli-adapter.ts": "export const createGithubCliAdapter = 1;\n",
      "apps/server/src/service/board-service.ts":
        'import { createGithubCliAdapter } from "../adapters/front-gate/github-cli-adapter.ts"; export const x = createGithubCliAdapter;\n',
    },
  },
  {
    rule: "hub-boundary-front-gate-merge-port-allowlist",
    files: {
      [F.frontGateMergePort]: "export const createFrontGateMergePort = 1;\n",
      "apps/server/src/adapters/front-gate/create-front-gate-ports.ts":
        'import { createFrontGateMergePort } from "./front-gate-merge-port.ts"; export const x = createFrontGateMergePort;\n',
    },
  },
  {
    rule: "hub-boundary-front-gate-store-allowlist",
    files: {
      "apps/server/src/adapters/front-gate/sqlite-front-gate-store.ts": "export const SqliteFrontGateRepo = 1;\n",
      "apps/server/src/service/board-service.ts":
        'import { SqliteFrontGateRepo } from "../adapters/front-gate/sqlite-front-gate-store.ts"; export const x = SqliteFrontGateRepo;\n',
    },
  },
  {
    rule: "hub-boundary-front-gate-route-allowlist",
    files: {
      "apps/server/src/api/front-gate-route.ts": "export const createFrontGateRouteHandler = 1;\n",
      [F.httpApp]:
        'import { createFrontGateRouteHandler } from "./front-gate-route.ts"; export const x = createFrontGateRouteHandler;\n',
    },
  },
  {
    rule: "hub-boundary-leak-scan-allowlist",
    files: {
      "apps/server/src/service/question-service.ts":
        'import { runLeakScan } from "@orca-board/leak-scan"; export const x = runLeakScan;\n',
    },
  },
];
