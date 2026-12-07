import { beforeAll, describe, expect, it } from "vitest";
import {
  cruiseTempWorkspace,
  initBaseCruiseOptions,
} from "./check-deps-fixture.ts";
import { HUB_BOUNDARY_DEPCRUISE_RULES } from "./hub-boundary/depcruise-rules.ts";
import { HUB_BOUNDARY_FILES as F } from "./hub-boundary/manifest.ts";

interface DepInjectionCase {
  readonly rule: string;
  readonly files: Readonly<Record<string, string>>;
}

const PRIMITIVE_AND_STORAGE_CASES: readonly DepInjectionCase[] = [
  {
    rule: "hub-boundary-child-process-allowlist",
    files: {
      "apps/server/src/service/bad-cp.ts":
        'export async function bad() { return import("node:child_process"); }\n',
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

const DISPATCH_AND_EXIT_CASES: readonly DepInjectionCase[] = [
  {
    rule: "hub-boundary-herdr-dispatch-allowlist",
    files: {
      [F.herdrDispatch]: "export const createHerdrDispatch = 1;\n",
      // 伪造与合法白名单同后缀的路径，必须因 ^ 根锚定被拦下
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
    rule: "hub-boundary-owner-routes-allowlist",
    files: {
      [F.ownerSendRoute]: "export const createOwnerSendRouteHandler = 1;\n",
      [F.httpApp]:
        'import { createOwnerSendRouteHandler } from "./owner-send-route.ts"; export const x = createOwnerSendRouteHandler;\n',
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

const HUB_AND_SURFACE_CASES: readonly DepInjectionCase[] = [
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
      [F.hubIndex]:
        'export type { HubRoleRuntimeFactory } from "./runtime/index.ts";\n',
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
      "apps/cli/src/run-command.ts":
        'import { createDefaultHcDriver } from "./practice/hc-driver.ts"; export const x = createDefaultHcDriver;\n',
    },
  },
  {
    rule: "hub-boundary-board-api-no-owner-send-client",
    files: {
      [F.boardOwnerSendClient]: "export const createOwnerSendClient = 1;\n",
      [F.boardApiClient]:
        'export { createOwnerSendClient } from "./owner-send-client.ts";\n',
    },
  },
];

beforeAll(async () => {
  await initBaseCruiseOptions();
});

async function collectViolatedRules(
  cases: readonly DepInjectionCase[],
  coveredRules: Set<string>,
): Promise<readonly { readonly expected: string; readonly exitCode: number; readonly hits: readonly string[] }[]> {
  const results: { readonly expected: string; readonly exitCode: number; readonly hits: readonly string[] }[] = [];
  for (const item of cases) {
    const outcome = await cruiseTempWorkspace(item.files);
    const hits = outcome.result.summary.violations.map((v) => v.rule.name);
    results.push({ expected: item.rule, exitCode: outcome.exitCode, hits });
    coveredRules.add(item.rule);
  }
  return results;
}

describe("ADR 0022 依赖图 20 条禁令逐条注入必红（含静态/重导出/动态 import 与后缀伪造）", () => {
  const coveredRules = new Set<string>();

  it("底层原语与存储封装（7 条规则）逐条越界必红", async () => {
    const outcomes = await collectViolatedRules(PRIMITIVE_AND_STORAGE_CASES, coveredRules);
    expect(outcomes.every((o) => o.exitCode !== 0 && o.hits.includes(o.expected))).toBe(true);
  });

  it("派发口、交办人二道门、状态写入口（5 条规则）逐条越界必红且拦住后缀伪造", async () => {
    const outcomes = await collectViolatedRules(DISPATCH_AND_EXIT_CASES, coveredRules);
    expect(outcomes.every((o) => o.exitCode !== 0 && o.hits.includes(o.expected))).toBe(true);
  });

  it("中枢目录与子目录边界、模拟辅助、CLI practice 与看板客户端（8 条规则）逐条越界必红且覆盖全集", async () => {
    const outcomes = await collectViolatedRules(HUB_AND_SURFACE_CASES, coveredRules);
    expect(outcomes.every((o) => o.exitCode !== 0 && o.hits.includes(o.expected))).toBe(true);
    const allRuleNames = new Set(HUB_BOUNDARY_DEPCRUISE_RULES.map((r) => r.name ?? ""));
    expect(coveredRules).toEqual(allRuleNames);
  });
});
