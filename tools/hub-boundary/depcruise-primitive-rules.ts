import type { IForbiddenRuleType } from "dependency-cruiser";
import { HUB_BOUNDARY_FILES as F } from "./manifest.ts";

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

export function anchoredExactFiles(paths: readonly string[]): string {
  return `^(?:${paths.map(escapeRegExp).join("|")})$`;
}

export function anchoredAllowlist(
  exactFiles: readonly string[],
  extraAnchoredPatterns: readonly string[] = [],
): string {
  const parts = [
    ...exactFiles.map((p) => `${escapeRegExp(p)}$`),
    ...extraAnchoredPatterns,
  ];
  return `^(?:${parts.join("|")})`;
}

export const APP_OR_PKG = "^(?:apps|packages)/";
export const SERVER_TESTS = "apps/server/src/.+\\.test\\.ts$";
export const SERVER_ASSEMBLY_PATTERN = "apps/server/src/[a-z0-9-]+-assembly\\.ts$";
export const OWNER_ROLE_SPAWN_SERVICE_PATTERN =
  "apps/server/src/service/owner-role-spawn-service\\.ts$";
const OWNER_ROLE_SPAWN_ROUTE_PATTERN =
  "apps/server/src/api/owner-role-spawn-route\\.ts$";
const FRONT_GATE_CHILD_PROCESS_ADAPTERS_PATTERN =
  "apps/server/src/adapters/front-gate/(?:front-gate-merge-port|git-bare-repo-helpers|github-cli-adapter|gitleaks-adapter)\\.ts$";
const FRONT_GATE_HTTP_ADAPTER_PATTERN =
  "apps/server/src/adapters/front-gate/research-http-adapter\\.ts$";
const LOCAL_QUOTA_ADAPTER_PATTERN = "apps/server/src/adapters/account-pool-quota\\.ts$";
const SQLITE_ADAPTER_PATTERN =
  "apps/server/src/adapters/(?:front-gate/|sqlite/)?sqlite-[^/]+\\.ts$";
const INTEGRATION_OR_E2E_TEST_FILES =
  "(?:apps|packages)/.+\\.(?:integration|e2e)(?:\\.test|-helper)\\.tsx?$";
export const ALL_TEST_AND_FIXTURE_FILES =
  "(?:apps|packages)/.+(?:\\.test|\\.(?:integration|e2e)-helper|-test-fixture)\\.tsx?$";

export const PRIMITIVE_AND_EXIT_RULES: readonly IForbiddenRuleType[] = [
  {
    name: "hub-boundary-child-process-allowlist",
    severity: "error",
    comment:
      "能力边界违规（ADR 0022）：node:child_process 只许白名单内的底层适配文件（含前台 4 个子进程适配文件、packages/leak-scan 的 gitleaks-runner/git-command 与本机查额度窄适配）引用。请通过受控适配器或中枢能力口调用，不要在业务层、类型文件或路由层直接起子进程。",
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
          F.leakScanGitleaksRunner,
          F.leakScanGitCommand,
        ],
        [
          FRONT_GATE_CHILD_PROCESS_ADAPTERS_PATTERN,
          LOCAL_QUOTA_ADAPTER_PATTERN,
          INTEGRATION_OR_E2E_TEST_FILES,
        ],
      ),
    },
    to: { path: "^(?:node:)?child_process$" },
  },
  {
    name: "hub-boundary-node-http-allowlist",
    severity: "error",
    comment:
      "能力边界违规（ADR 0018 / 0022）：底层网络模块（node:http / https / http2 / net / tls / dns / dgram、undici、web-push）只许前台调研库适配文件 research-http-adapter.ts、服务端 HTTP 生命周期与练习驱动引用，禁止业务层、纯类型文件或扫描包绕过前台直接发外网请求。",
    from: {
      path: APP_OR_PKG,
      pathNot: anchoredAllowlist(
        [F.serverLifecycle, F.boardSeg5SseProxy, F.cliPracticeHcDriver],
        [FRONT_GATE_HTTP_ADAPTER_PATTERN, ALL_TEST_AND_FIXTURE_FILES],
      ),
    },
    to: {
      path: [
        "^(?:node:)?(?:http|https|http2|net|tls|dns|dgram)$",
        "^(?:undici|web-push)(?:/|$)",
        "^node_modules/(?:undici|web-push)(?:/|$)",
        "^(?:apps|packages)/[^/]+/node_modules/(?:undici|web-push)(?:/|$)",
      ],
    },
  },
  {
    name: "hub-boundary-sqlite-allowlist",
    severity: "error",
    comment:
      "能力边界违规（ADR 0022）：node:sqlite 只许白名单内的存储适配文件（apps/server/src/adapters/(front-gate/|sqlite/)?sqlite-*.ts）与中枢模拟环境引用，且所有非写入口存储文件均受 SQL 规则约束、禁止触碰三张中枢状态表。",
    from: {
      path: APP_OR_PKG,
      pathNot: anchoredAllowlist(
        [
          F.hubSimEnv,
          F.hubSimDriver,
          F.sqliteHubStateWriterTest,
          F.sqliteStoreTest,
          F.leakScanQuoteCacheDb,
          F.leakScanQuoteCacheStore,
          F.leakScanQuoteCacheIntegrityTest,
        ],
        [SQLITE_ADAPTER_PATTERN],
      ),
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
      "能力边界违规（ADR 0022）：sqlite-hub-schema.ts 仅存放中枢建表 DDL，只许 sqlite-migrations.ts 引用。",
    from: {
      path: APP_OR_PKG,
      pathNot: anchoredExactFiles([F.sqliteMigrations]),
    },
    to: { path: anchoredExactFiles([F.sqliteHubSchema]) },
  },
  {
    name: "hub-boundary-sqlite-hub-state-migrations-allowlist",
    severity: "error",
    comment:
      "能力边界违规（ADR 0022）：sqlite-hub-state-migrations.ts 仅存放中枢状态表结构迁移 DDL，只许 sqlite-migration-list.ts 引用。",
    from: {
      path: APP_OR_PKG,
      pathNot: anchoredExactFiles([F.sqliteMigrationList]),
    },
    to: { path: anchoredExactFiles([F.sqliteHubStateMigrations]) },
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
      "能力边界违规（ADR 0022）：派发口（herdr-dispatch.ts）只许组合根（index.ts / *-assembly.ts）、中枢 runtime/ 与交办人合法出口（owner-send-service.ts、agent-launch-service.ts）引用。",
    from: {
      path: APP_OR_PKG,
      pathNot: anchoredAllowlist(
        [F.serverIndex, F.ownerSendService, F.agentLaunchService],
        [SERVER_ASSEMBLY_PATTERN, "apps/server/src/service/hub/runtime/", SERVER_TESTS],
      ),
    },
    to: { path: anchoredExactFiles([F.herdrDispatch]) },
  },
  {
    name: "hub-boundary-owner-send-exit-allowlist",
    severity: "error",
    comment:
      "能力边界违规（ADR 0022）：交办人发话出口（owner-send-service.ts）只许组合根（index.ts / *-assembly.ts）与专属发话路由 owner-send-route.ts 引用，禁止其他业务模块或公共路由引用。",
    from: {
      path: APP_OR_PKG,
      pathNot: anchoredAllowlist(
        [F.serverIndex, F.ownerSendRoute],
        [SERVER_ASSEMBLY_PATTERN, SERVER_TESTS],
      ),
    },
    to: { path: anchoredExactFiles([F.ownerSendService]) },
  },
  {
    name: "hub-boundary-owner-launch-exit-allowlist",
    severity: "error",
    comment:
      "能力边界违规（ADR 0022）：交办人起 AI 出口（agent-launch-service.ts）只许组合根（index.ts / *-assembly.ts）与专属路由 owner-launch-route.ts 引用，禁止其他业务模块或公共路由引用。",
    from: {
      path: APP_OR_PKG,
      pathNot: anchoredAllowlist(
        [F.serverIndex, F.ownerLaunchRoute],
        [SERVER_ASSEMBLY_PATTERN, SERVER_TESTS],
      ),
    },
    to: { path: anchoredExactFiles([F.agentLaunchService]) },
  },
  {
    name: "hub-boundary-owner-role-spawn-exit-allowlist",
    severity: "error",
    comment:
      "能力边界违规（ADR 0022）：交办人起角色专属出口（owner-role-spawn-service.ts）只许组合根（index.ts / *-assembly.ts）与专属路由 owner-role-spawn-route.ts 引用，禁止其他业务模块引用。",
    from: {
      path: APP_OR_PKG,
      pathNot: anchoredAllowlist(
        [F.serverIndex],
        [SERVER_ASSEMBLY_PATTERN, OWNER_ROLE_SPAWN_ROUTE_PATTERN, SERVER_TESTS],
      ),
    },
    to: { path: `^${OWNER_ROLE_SPAWN_SERVICE_PATTERN}` },
  },
  {
    name: "hub-boundary-owner-routes-allowlist",
    severity: "error",
    comment:
      "能力边界违规（ADR 0022）：交办人专属路由（owner-send-route.ts、owner-launch-route.ts、owner-role-spawn-route.ts）只许组合根（index.ts / *-assembly.ts）挂载，禁止并回公共 orpc-router.ts 或 http-app.ts。",
    from: {
      path: APP_OR_PKG,
      pathNot: anchoredAllowlist([F.serverIndex], [SERVER_ASSEMBLY_PATTERN, SERVER_TESTS]),
    },
    to: {
      path: anchoredAllowlist(
        [F.ownerSendRoute, F.ownerLaunchRoute],
        [OWNER_ROLE_SPAWN_ROUTE_PATTERN],
      ),
    },
  },
  {
    name: "hub-boundary-server-assembly-allowlist",
    severity: "error",
    comment:
      "能力边界违规（ADR 0022）：服务端根级组装模块（apps/server/src/*-assembly.ts）只许组合根 index.ts 与测试引用，禁止业务层、路由层或适配层反引组装模块绕过能力边界。",
    from: {
      path: APP_OR_PKG,
      pathNot: anchoredAllowlist([F.serverIndex], [SERVER_TESTS]),
    },
    to: { path: `^${SERVER_ASSEMBLY_PATTERN}` },
  },
  {
    name: "hub-boundary-state-writer-allowlist",
    severity: "error",
    comment:
      "能力边界违规（ADR 0022）：工作组状态写入口（sqlite-hub-state-writer.ts）只许存储组装处 sqlite-hub-store.ts、崩溃模拟包装 hub-sim-crash-store.ts 与中枢 processor/ 引用。",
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
      "能力边界违规（ADR 0022）：sqlite-store-bundle.ts 同时返回 store、stateWriter 与前台写库能力，正式代码只许组合根（index.ts / *-assembly.ts）引用（测试文件可通过 SERVER_TESTS 组装真实存储）。其余模块请引用公共 sqlite-store.ts。",
    from: {
      path: APP_OR_PKG,
      pathNot: anchoredAllowlist(
        [F.serverIndex, F.sqliteStoreBundleTest],
        [SERVER_ASSEMBLY_PATTERN, SERVER_TESTS],
      ),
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
];
