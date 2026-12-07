import type { IForbiddenRuleType } from "dependency-cruiser";
import {
  APP_OR_PKG,
  OWNER_ROLE_SPAWN_SERVICE_PATTERN,
  PRIMITIVE_AND_EXIT_RULES,
  SERVER_ASSEMBLY_PATTERN,
  SERVER_TESTS,
  anchoredAllowlist,
  anchoredExactFiles,
} from "./depcruise-primitive-rules.ts";
import { HUB_BOUNDARY_FILES as F } from "./manifest.ts";

const HUB_AND_SURFACE_RULES: readonly IForbiddenRuleType[] = [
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
      "能力边界违规（ADR 0022）：中枢 runtime/index.ts 不进中枢公共导出，只许组合根（index.ts / *-assembly.ts）与交办人起角色专属出口（owner-role-spawn-service.ts）引用。",
    from: {
      path: APP_OR_PKG,
      pathNot: anchoredAllowlist(
        [F.serverIndex],
        [
          SERVER_ASSEMBLY_PATTERN,
          OWNER_ROLE_SPAWN_SERVICE_PATTERN,
          "apps/server/src/service/hub/runtime/",
        ],
      ),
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
      pathNot:
        "^(?:apps/server/src/service/hub/hub-sim-.+\\.ts$|apps/server/src/service/hub/.+\\.test\\.ts$)",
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
    name: "hub-boundary-cli-run-exit-allowlist",
    severity: "error",
    comment:
      "能力边界违规（ADR 0022）：命令行起 AI 出口（apps/cli/src/run-command.ts）只许命令分发入口 runner.ts、包入口 index.ts 与测试引用，禁止其他子命令模块直接引入。",
    from: {
      path: APP_OR_PKG,
      pathNot: anchoredAllowlist(
        [F.cliRunner, F.cliIndex],
        ["apps/cli/src/.+\\.test\\.ts$"],
      ),
    },
    to: { path: anchoredExactFiles([F.cliRunCommand]) },
  },
  {
    name: "hub-boundary-cli-no-internal-index-import",
    severity: "error",
    comment:
      "能力边界违规（ADR 0022）：apps/cli/src/ 内部正式代码禁止反向引用桶文件 apps/cli/src/index.ts（防止绕过 run-command.ts 出口白名单）。",
    from: {
      path: "^apps/cli/src/",
      pathNot: "^apps/cli/src/.+\\.test\\.ts$",
    },
    to: { path: anchoredExactFiles([F.cliIndex]) },
  },
  {
    name: "hub-boundary-board-owner-send-allowlist",
    severity: "error",
    comment:
      "能力边界违规（ADR 0022）：看板发话出口（apps/board/src/owner-send-client.ts）只许包入口 index.ts、会话组装与发话输入框链路（use-board-session / BoardMainView / ConversationView / MessageComposer / use-composer）及测试引用，禁止通用客户端或其他看板模块引用。",
    from: {
      path: APP_OR_PKG,
      pathNot: anchoredAllowlist(
        [
          F.boardIndex,
          F.boardUseSession,
          F.boardMainView,
          F.boardConversationView,
          F.boardMessageComposer,
          F.boardUseComposer,
        ],
        ["apps/board/src/.+\\.test\\.tsx?$"],
      ),
    },
    to: { path: anchoredExactFiles([F.boardOwnerSendClient]) },
  },
  {
    name: "hub-boundary-board-no-internal-index-import",
    severity: "error",
    comment:
      "能力边界违规（ADR 0022）：apps/board/src/ 内部正式代码禁止反向引用桶文件 apps/board/src/index.ts（防止绕过 owner-send-client.ts 出口白名单）。",
    from: {
      path: "^apps/board/src/",
      pathNot: "^apps/board/src/.+\\.test\\.tsx?$",
    },
    to: { path: anchoredExactFiles([F.boardIndex]) },
  },
  {
    name: "hub-boundary-front-gate-adapters-allowlist",
    severity: "error",
    comment:
      "能力边界违规（ADR 0018 / 0022）：前台外发适配模块（apps/server/src/adapters/front-gate/*，除纯类型 outbound-types.ts 与存储适配 sqlite-*.ts）只许组合根（index.ts / *-assembly.ts）、前台适配目录内部与测试引用，禁止其他业务或路由绕过前台直连外发适配器。",
    from: {
      path: APP_OR_PKG,
      pathNot: anchoredAllowlist(
        [F.serverIndex],
        [
          SERVER_ASSEMBLY_PATTERN,
          "apps/server/src/adapters/front-gate/",
          SERVER_TESTS,
        ],
      ),
    },
    to: {
      path: "^apps/server/src/adapters/front-gate/.+",
      pathNot:
        "^apps/server/src/adapters/front-gate/(?:outbound-types\\.ts$|sqlite-[^/]+\\.ts$)",
    },
  },
  {
    name: "hub-boundary-front-gate-store-allowlist",
    severity: "error",
    comment:
      "能力边界违规（ADR 0018 / 0022）：前台写库适配（apps/server/src/adapters/front-gate/sqlite-*.ts）只许存储组装与迁移处（sqlite-migrations.ts / sqlite-storage-core.ts / sqlite-store-bundle.ts）、前台适配内部与测试引用，禁止业务层或路由层直接获取前台写库能力。",
    from: {
      path: APP_OR_PKG,
      pathNot: anchoredAllowlist(
        [F.sqliteMigrations, F.sqliteStorageCore, F.sqliteStoreBundle],
        ["apps/server/src/adapters/front-gate/", SERVER_TESTS],
      ),
    },
    to: {
      path: "^apps/server/src/adapters/front-gate/sqlite-[^/]+\\.ts$",
    },
  },
  {
    name: "hub-boundary-front-gate-route-allowlist",
    severity: "error",
    comment:
      "能力边界违规（ADR 0018 / 0022）：前台专属路由（apps/server/src/api/front-gate-route.ts）只许组合根（index.ts / *-assembly.ts）挂载，禁止并回公共 orpc-router.ts 或 http-app.ts。",
    from: {
      path: APP_OR_PKG,
      pathNot: anchoredAllowlist(
        [F.serverIndex],
        [SERVER_ASSEMBLY_PATTERN, SERVER_TESTS],
      ),
    },
    to: { path: "^apps/server/src/api/front-gate-route\\.ts$" },
  },
];

export const HUB_BOUNDARY_DEPCRUISE_RULES: readonly IForbiddenRuleType[] = [
  ...PRIMITIVE_AND_EXIT_RULES,
  ...HUB_AND_SURFACE_RULES,
];
