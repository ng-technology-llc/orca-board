import type { IForbiddenRuleType } from "dependency-cruiser";
import { HUB_BOUNDARY_FILES as F } from "./manifest.ts";

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function anchoredExactFiles(paths: readonly string[]): string {
  return `^(?:${paths.map(escapeRegExp).join("|")})$`;
}

function anchoredAllowlist(
  exactFiles: readonly string[],
  extraAnchoredPatterns: readonly string[] = [],
): string {
  const parts = [
    ...exactFiles.map((p) => `${escapeRegExp(p)}$`),
    ...extraAnchoredPatterns,
  ];
  return `^(?:${parts.join("|")})`;
}

const APP_OR_PKG = "^(?:apps|packages)/";
const SERVER_TESTS = "apps/server/src/.+\\.test\\.ts$";
const INTEGRATION_OR_E2E_TESTS = "(?:apps|packages)/.+\\.(?:integration|e2e)\\.test\\.tsx?$";

export const HUB_BOUNDARY_DEPCRUISE_RULES: readonly IForbiddenRuleType[] = [
  {
    name: "hub-boundary-child-process-allowlist",
    severity: "error",
    comment:
      "能力边界违规（ADR 0022）：node:child_process 只许白名单内的底层适配文件引用。请通过受控适配器或中枢能力口调用，不要在业务层或路由层直接起子进程；确需新增底层适配文件时走 check-adjustment 单。",
    from: {
      path: APP_OR_PKG,
      pathNot: anchoredAllowlist(
        [
          F.herdrConnection,
          F.processTree,
          F.projectResolver,
          F.cliOpenCommand,
          F.cliServeCommand,
          F.cliServicePlatform,
          F.cliTailscaleSchemas,
          F.cliPracticeFixture,
          F.cliPracticeHcDriver,
        ],
        [INTEGRATION_OR_E2E_TESTS],
      ),
    },
    to: { path: "^(?:node:)?child_process$" },
  },
  {
    name: "hub-boundary-sqlite-allowlist",
    severity: "error",
    comment:
      "能力边界违规（ADR 0022）：node:sqlite 只许白名单内的存储适配文件与中枢模拟环境引用。业务代码请经公共 StoragePort/HubStoragePort 读取或建行，不要直接打开数据库连接。",
    from: {
      path: APP_OR_PKG,
      pathNot: anchoredAllowlist([
        F.sqliteAuthEvents,
        F.sqliteConversationSessions,
        F.sqliteHubEventsRepo,
        F.sqliteHubStateWriter,
        F.sqliteHubStore,
        F.sqliteHubTx,
        F.sqliteMigrations,
        F.sqliteStorageCore,
        F.hubSimEnv,
        F.hubSimDriver,
        F.sqliteHubStateWriterTest,
        F.sqliteStoreTest,
      ]),
    },
    to: { path: "^(?:node:)?sqlite$" },
  },
  {
    name: "hub-boundary-sqlite-storage-core-allowlist",
    severity: "error",
    comment:
      "能力边界违规（ADR 0022）：sqlite-storage-core.ts 暴露底层数据库连接，只许 sqlite-store.ts 与 sqlite-store-bundle.ts 引用。其余模块请引用公共 sqlite-store.ts（仅返回 StoragePort）。",
    from: {
      path: APP_OR_PKG,
      pathNot: anchoredExactFiles([F.sqliteStore, F.sqliteStoreBundle]),
    },
    to: { path: anchoredExactFiles([F.sqliteStorageCore]) },
  },
  {
    name: "hub-boundary-sqlite-hub-schema-allowlist",
    severity: "error",
    comment:
      "能力边界违规（ADR 0022）：sqlite-hub-schema.ts 仅存放建表 DDL，只许 sqlite-migrations.ts 引用。",
    from: {
      path: APP_OR_PKG,
      pathNot: anchoredExactFiles([F.sqliteMigrations]),
    },
    to: { path: anchoredExactFiles([F.sqliteHubSchema]) },
  },
  {
    name: "hub-boundary-herdr-connection-allowlist",
    severity: "error",
    comment:
      "能力边界违规（ADR 0022）：herdr-connection.ts 只许 herdr-actions.ts、herdr-client.ts 与 herdr-dispatch.ts 引用。其余代码只准通过公共 HerdrClientPort 或受控派发口访问 herdr-core。",
    from: {
      path: APP_OR_PKG,
      pathNot: anchoredAllowlist(
        [F.herdrActions, F.herdrClient, F.herdrDispatch],
        [SERVER_TESTS],
      ),
    },
    to: { path: anchoredExactFiles([F.herdrConnection]) },
  },
  {
    name: "hub-boundary-herdr-dispatch-allowlist",
    severity: "error",
    comment:
      "能力边界违规（ADR 0022）：派发口（herdr-dispatch.ts）只许组合根 index.ts、中枢 runtime/ 与交办人合法出口（owner-send-service.ts、agent-launch-service.ts）引用。严禁其他服务或路由绕过中枢直接拿派发口发话或起终端。",
    from: {
      path: APP_OR_PKG,
      pathNot: anchoredAllowlist(
        [F.serverIndex, F.ownerSendService, F.agentLaunchService],
        ["apps/server/src/service/hub/runtime/", SERVER_TESTS],
      ),
    },
    to: { path: anchoredExactFiles([F.herdrDispatch]) },
  },
  {
    name: "hub-boundary-owner-send-exit-allowlist",
    severity: "error",
    comment:
      "能力边界违规（ADR 0022）：交办人发话出口（owner-send-service.ts）只许组合根 index.ts 与专属发话路由 owner-send-route.ts 引用，禁止其他业务模块或公共路由引用。",
    from: {
      path: APP_OR_PKG,
      pathNot: anchoredAllowlist([F.serverIndex, F.ownerSendRoute], [SERVER_TESTS]),
    },
    to: { path: anchoredExactFiles([F.ownerSendService]) },
  },
  {
    name: "hub-boundary-owner-launch-exit-allowlist",
    severity: "error",
    comment:
      "能力边界违规（ADR 0022）：交办人起 AI 出口（agent-launch-service.ts）只许组合根 index.ts 与专属路由 owner-launch-route.ts 引用，禁止其他业务模块或公共路由引用。",
    from: {
      path: APP_OR_PKG,
      pathNot: anchoredAllowlist([F.serverIndex, F.ownerLaunchRoute], [SERVER_TESTS]),
    },
    to: { path: anchoredExactFiles([F.agentLaunchService]) },
  },
  {
    name: "hub-boundary-owner-routes-allowlist",
    severity: "error",
    comment:
      "能力边界违规（ADR 0022）：交办人专属路由（owner-send-route.ts、owner-launch-route.ts）只许组合根 index.ts 挂载，禁止并回公共 orpc-router.ts 或 http-app.ts。",
    from: {
      path: APP_OR_PKG,
      pathNot: anchoredAllowlist([F.serverIndex], [SERVER_TESTS]),
    },
    to: { path: anchoredExactFiles([F.ownerSendRoute, F.ownerLaunchRoute]) },
  },
  {
    name: "hub-boundary-state-writer-allowlist",
    severity: "error",
    comment:
      "能力边界违规（ADR 0022）：工作组状态写入口（sqlite-hub-state-writer.ts）只许存储组装处 sqlite-hub-store.ts、崩溃模拟包装 hub-sim-crash-store.ts 与中枢 processor/ 引用。严禁别处绕过处理循环直接改工作组状态。",
    from: {
      path: APP_OR_PKG,
      pathNot: anchoredAllowlist(
        [F.sqliteHubStore, F.hubSimCrashStore, F.sqliteHubStateWriterTest],
        ["apps/server/src/service/hub/processor/"],
      ),
    },
    to: { path: anchoredExactFiles([F.sqliteHubStateWriter]) },
  },
  {
    name: "hub-boundary-store-bundle-allowlist",
    severity: "error",
    comment:
      "能力边界违规（ADR 0022）：sqlite-store-bundle.ts 同时返回 store 与 stateWriter，只许组合根 apps/server/src/index.ts 引用。其余模块请引用公共 sqlite-store.ts。",
    from: {
      path: APP_OR_PKG,
      pathNot: anchoredExactFiles([F.serverIndex, F.sqliteStoreBundleTest]),
    },
    to: { path: anchoredExactFiles([F.sqliteStoreBundle]) },
  },
  {
    name: "hub-boundary-hub-store-factory-allowlist",
    severity: "error",
    comment:
      "能力边界违规（ADR 0022）：sqlite-hub-store.ts 导出 createSqliteHubBundle，只许存储组装处（sqlite-store.ts、sqlite-store-bundle.ts）与中枢模拟驱动（hub-sim-driver.ts）引用。",
    from: {
      path: APP_OR_PKG,
      pathNot: anchoredExactFiles([
        F.sqliteStore,
        F.sqliteStoreBundle,
        F.hubSimDriver,
        F.sqliteHubStateWriterTest,
        F.hubSimCrashStoreTest,
      ]),
    },
    to: { path: anchoredExactFiles([F.sqliteHubStore]) },
  },
  {
    name: "hub-boundary-hub-internal-no-external-import",
    severity: "error",
    comment:
      "能力边界违规（ADR 0022）：中枢外不准穿透引用 apps/server/src/service/hub/ 内部文件，请通过公开入口 service/hub/index.ts 导入（runtime/index.ts 仅对受控入口开放）。",
    from: {
      path: APP_OR_PKG,
      pathNot: "^apps/server/src/service/hub/",
    },
    to: {
      path: "^apps/server/src/service/hub/.+",
      pathNot: anchoredExactFiles([F.hubIndex, F.hubRuntimeIndex]),
    },
  },
  {
    name: "hub-boundary-hub-processor-internal-allowlist",
    severity: "error",
    comment:
      "能力边界违规（ADR 0022）：中枢 processor/ 内部文件只许 processor/ 自己引用，中枢内其他模块（如 reconciler、executor）不得跨子目录穿透引用。",
    from: {
      path: APP_OR_PKG,
      pathNot: "^apps/server/src/service/hub/processor/",
    },
    to: {
      path: "^apps/server/src/service/hub/processor/.+",
      pathNot: anchoredExactFiles([F.hubProcessorIndex]),
    },
  },
  {
    name: "hub-boundary-hub-processor-entry-allowlist",
    severity: "error",
    comment:
      "能力边界违规（ADR 0022）：中枢 processor/index.ts 入口只许中枢服务入口 hub-service.ts 引用，禁止其他模块直接驱动处理循环或改状态。",
    from: {
      path: APP_OR_PKG,
      pathNot: anchoredAllowlist([F.hubService], ["apps/server/src/service/hub/processor/"]),
    },
    to: { path: anchoredExactFiles([F.hubProcessorIndex]) },
  },
  {
    name: "hub-boundary-hub-runtime-entry-allowlist",
    severity: "error",
    comment:
      "能力边界违规（ADR 0022）：中枢 runtime/index.ts 不进中枢公共导出，只许组合根 apps/server/src/index.ts（及后续经 check-adjustment 登记的交办人起角色专属出口）引用。",
    from: {
      path: APP_OR_PKG,
      pathNot: anchoredAllowlist([F.serverIndex], ["apps/server/src/service/hub/runtime/"]),
    },
    to: { path: anchoredExactFiles([F.hubRuntimeIndex]) },
  },
  {
    name: "hub-boundary-hub-runtime-internal-allowlist",
    severity: "error",
    comment:
      "能力边界违规（ADR 0022）：中枢 runtime/ 内部文件只许 runtime/ 自己引用，外部请通过受控入口 runtime/index.ts 接入。",
    from: {
      path: APP_OR_PKG,
      pathNot: "^apps/server/src/service/hub/runtime/",
    },
    to: {
      path: "^apps/server/src/service/hub/runtime/.+",
      pathNot: anchoredExactFiles([F.hubRuntimeIndex]),
    },
  },
  {
    name: "hub-boundary-hub-sim-no-prod-import",
    severity: "error",
    comment:
      "能力边界违规（ADR 0022）：中枢模拟辅助文件（hub-sim-*.ts）仅用于模拟测试与 nightly 回归，禁止任何正式代码引用。",
    from: {
      path: APP_OR_PKG,
      pathNot: "^(?:apps/server/src/service/hub/hub-sim-.+\\.ts$|apps/server/src/service/hub/.+\\.test\\.ts$)",
    },
    to: { path: "^apps/server/src/service/hub/hub-sim-.+\\.ts$" },
  },
  {
    name: "hub-boundary-cli-no-practice-import",
    severity: "error",
    comment:
      "能力边界违规（ADR 0022）：命令行正式代码禁止引用练习目录 apps/cli/src/practice/ 或 practice-bin.ts（其中封装了 hc run/send/keys 驱动）。",
    from: {
      path: APP_OR_PKG,
      pathNot: anchoredAllowlist(
        [F.cliPracticeBin],
        ["apps/cli/src/practice/", "apps/cli/src/.+\\.test\\.ts$"],
      ),
    },
    to: { path: "^apps/cli/src/(?:practice/|practice-bin\\.ts$)" },
  },
  {
    name: "hub-boundary-board-api-no-owner-send-client",
    severity: "error",
    comment:
      "能力边界违规（ADR 0022）：看板公共客户端 api-client.ts 禁止引用独立发话客户端 owner-send-client.ts，避免将发话能力重新挂回通用客户端。",
    from: { path: anchoredExactFiles([F.boardApiClient]) },
    to: { path: anchoredExactFiles([F.boardOwnerSendClient]) },
  },
];
