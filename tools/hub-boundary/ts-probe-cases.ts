export interface ProbeCase {
  readonly id: string;
  readonly relPath: string;
  readonly expectCompile: "fail" | "pass";
  readonly expectedCodes?: readonly number[];
  readonly code: string;
  readonly description: string;
}

const PROPERTY_MISSING_CODES = [2339, 2551] as const;
const EXPORT_MISSING_CODES = [2305, 2459, 2724] as const;

export const SERVER_PROBES: readonly ProbeCase[] = [
  {
    id: "server-herdr-client-no-send",
    relPath: "apps/server/src/__probe-herdr-client-send.ts",
    expectCompile: "fail",
    expectedCodes: PROPERTY_MISSING_CODES,
    description: "公共 HerdrClientPort 上禁止存在 sendToTerminal",
    code: 'import type { HerdrClientPort } from "./adapters/herdr-types.ts";\nexport function bad(c: HerdrClientPort): unknown { return c.sendToTerminal({ terminal: "t1", text: "hi" }); }\n',
  },
  {
    id: "server-herdr-client-no-run",
    relPath: "apps/server/src/__probe-herdr-client-run.ts",
    expectCompile: "fail",
    expectedCodes: PROPERTY_MISSING_CODES,
    description: "公共 HerdrClientPort 上禁止存在 runTerminal",
    code: 'import type { HerdrClientPort } from "./adapters/herdr-types.ts";\nexport function bad(c: HerdrClientPort): unknown { return c.runTerminal({ argv: ["claude"] }); }\n',
  },
  {
    id: "server-herdr-client-no-keys",
    relPath: "apps/server/src/__probe-herdr-client-keys.ts",
    expectCompile: "fail",
    expectedCodes: PROPERTY_MISSING_CODES,
    description: "公共 HerdrClientPort 上禁止存在 sendKeys",
    code: 'import type { HerdrClientPort } from "./adapters/herdr-types.ts";\nexport function bad(c: HerdrClientPort): unknown { return c.sendKeys({ terminal: "t1", keys: ["Enter"] }); }\n',
  },
  {
    id: "server-hub-storage-no-upsert-wg",
    relPath: "apps/server/src/__probe-hub-storage-wg.ts",
    expectCompile: "fail",
    expectedCodes: PROPERTY_MISSING_CODES,
    description: "公共 HubStoragePort 上禁止存在 upsertWorkGroup",
    code: 'import type { HubStoragePort } from "./adapters/sqlite-hub-types.ts";\nexport function bad(h: HubStoragePort): unknown { return h.upsertWorkGroup; }\n',
  },
  {
    id: "server-hub-storage-no-update-wg",
    relPath: "apps/server/src/__probe-hub-storage-update-wg.ts",
    expectCompile: "fail",
    expectedCodes: PROPERTY_MISSING_CODES,
    description: "公共 HubStoragePort 上禁止存在 updateWorkGroup",
    code: 'import type { HubStoragePort } from "./adapters/sqlite-hub-types.ts";\nexport function bad(h: HubStoragePort): unknown { return h.updateWorkGroup; }\n',
  },
  {
    id: "server-hub-storage-no-halt-wg",
    relPath: "apps/server/src/__probe-hub-storage-halt.ts",
    expectCompile: "fail",
    expectedCodes: PROPERTY_MISSING_CODES,
    description: "公共 HubStoragePort 上禁止存在 setWorkGroupQueueHalted",
    code: 'import type { HubStoragePort } from "./adapters/sqlite-hub-types.ts";\nexport function bad(h: HubStoragePort): unknown { return h.setWorkGroupQueueHalted; }\n',
  },
  {
    id: "server-hub-storage-no-update-subtask",
    relPath: "apps/server/src/__probe-hub-storage-st.ts",
    expectCompile: "fail",
    expectedCodes: PROPERTY_MISSING_CODES,
    description: "公共 HubStoragePort 上禁止存在 updateSubTask",
    code: 'import type { HubStoragePort } from "./adapters/sqlite-hub-types.ts";\nexport function bad(h: HubStoragePort): unknown { return h.updateSubTask; }\n',
  },
  {
    id: "server-hub-storage-no-save-liaison",
    relPath: "apps/server/src/__probe-hub-storage-liaison.ts",
    expectCompile: "fail",
    expectedCodes: PROPERTY_MISSING_CODES,
    description: "公共 HubStoragePort 上禁止存在 saveLiaison",
    code: 'import type { HubStoragePort } from "./adapters/sqlite-hub-types.ts";\nexport function bad(h: HubStoragePort): unknown { return h.saveLiaison; }\n',
  },
  {
    id: "server-storage-no-state-writer",
    relPath: "apps/server/src/__probe-storage-writer.ts",
    expectCompile: "fail",
    expectedCodes: PROPERTY_MISSING_CODES,
    description: "公共 StoragePort 上禁止暴露 stateWriter",
    code: 'import type { StoragePort } from "./adapters/sqlite-store.ts";\nexport function bad(s: StoragePort): unknown { return s.stateWriter; }\n',
  },
  {
    id: "server-sqlite-store-no-bundle-export",
    relPath: "apps/server/src/__probe-sqlite-store-export.ts",
    expectCompile: "fail",
    expectedCodes: EXPORT_MISSING_CODES,
    description: "公共 sqlite-store.ts 禁止导出 createSqliteStoreBundle",
    code: 'import { createSqliteStoreBundle } from "./adapters/sqlite-store.ts";\nexport const leaked = createSqliteStoreBundle;\n',
  },
  {
    id: "server-sqlite-store-no-open-db",
    relPath: "apps/server/src/__probe-sqlite-store-open-db.ts",
    expectCompile: "fail",
    expectedCodes: EXPORT_MISSING_CODES,
    description: "公共 sqlite-store.ts 禁止导出 openMigratedSqliteDb",
    code: 'import { openMigratedSqliteDb } from "./adapters/sqlite-store.ts";\nexport const leaked = openMigratedSqliteDb;\n',
  },
  {
    id: "server-sqlite-store-no-sqlite-storage",
    relPath: "apps/server/src/__probe-sqlite-store-storage.ts",
    expectCompile: "fail",
    expectedCodes: EXPORT_MISSING_CODES,
    description: "公共 sqlite-store.ts 禁止导出 SqliteStorage",
    code: 'import { SqliteStorage } from "./adapters/sqlite-store.ts";\nexport const leaked = SqliteStorage;\n',
  },
  {
    id: "server-orpc-router-no-send-message",
    relPath: "apps/server/src/__probe-orpc-router-send.ts",
    expectCompile: "fail",
    expectedCodes: PROPERTY_MISSING_CODES,
    description: "服务端通用路由 ServerOrpcRouter 上禁止存在 agents.sendMessage",
    code: 'import type { ServerOrpcRouter } from "./api/orpc-router.ts";\nexport function bad(r: ServerOrpcRouter): unknown { return r.agents.sendMessage; }\n',
  },
  {
    id: "server-orpc-router-no-launch",
    relPath: "apps/server/src/__probe-orpc-router-launch.ts",
    expectCompile: "fail",
    expectedCodes: PROPERTY_MISSING_CODES,
    description: "服务端通用路由 ServerOrpcRouter 上禁止存在 agents.launch",
    code: 'import type { ServerOrpcRouter } from "./api/orpc-router.ts";\nexport function bad(r: ServerOrpcRouter): unknown { return r.agents.launch; }\n',
  },
  {
    id: "server-hub-index-no-runtime-factory",
    relPath: "apps/server/src/__probe-hub-index-runtime.ts",
    expectCompile: "fail",
    expectedCodes: EXPORT_MISSING_CODES,
    description: "中枢公共入口 service/hub/index.ts 禁止导出 HubRoleRuntimeFactory",
    code: 'import type { HubRoleRuntimeFactory } from "./service/hub/index.ts";\nexport type Leaked = HubRoleRuntimeFactory;\n',
  },
  {
    id: "server-hub-runtime-compiles",
    relPath: "apps/server/src/service/hub/runtime/__probe-role-runtime.ts",
    expectCompile: "pass",
    description: "service/hub/runtime/ 下基于 HerdrDispatchPort 实现 HubRoleRuntimePort 必须编译得过",
    code: [
      'import { AgentIdSchema, TerminalIdSchema } from "@orca-board/contract";',
      'import type { HerdrDispatchPort } from "../../../adapters/herdr-dispatch.ts";',
      'import type { HubRoleRuntimePort } from "../hub-types.ts";',
      'import type { HubRoleRuntimeCapabilities, HubRoleRuntimeFactory } from "./index.ts";',
      "export const createProbeRuntime: HubRoleRuntimeFactory = (caps: HubRoleRuntimeCapabilities): HubRoleRuntimePort => {",
      "  const dispatch: HerdrDispatchPort = caps.herdrDispatch;",
      "  return {",
      "    getAgentRuntimeSnapshot: () => null,",
      "    async dispatchWake(batch) {",
      '      if (batch.terminalId === null) return { delivered: false, reason: "missing_terminal" };',
      "      await dispatch.sendToTerminal({ terminal: batch.terminalId, text: batch.wakeId });",
      "      return { delivered: true };",
      "    },",
      "    confirmWakeRead: () => Promise.resolve(true),",
      "    stopRoleForBreaker: () => Promise.resolve(),",
      "    async respawnLostRole(params) {",
      '      const term = await dispatch.runTerminal({ name: params.roleSlotKey, cwd: "/workspace", argv: ["claude"] });',
      "      return { agentId: AgentIdSchema.parse(`m1:${term.address}`), terminalId: TerminalIdSchema.parse(`m1:${term.address}`) };",
      "    },",
      "  };",
      "};",
      "",
    ].join("\n"),
  },
];

export const BOARD_PROBES: readonly ProbeCase[] = [
  {
    id: "board-client-no-send-message",
    relPath: "apps/board/src/__probe-board-send.ts",
    expectCompile: "fail",
    expectedCodes: PROPERTY_MISSING_CODES,
    description: "看板通用客户端 BoardApiClientBundle 上禁止存在 client.agents.sendMessage",
    code: 'import type { BoardApiClientBundle } from "./api-client.ts";\nexport function bad(b: BoardApiClientBundle): unknown { return b.client.agents.sendMessage; }\n',
  },
  {
    id: "board-client-no-launch",
    relPath: "apps/board/src/__probe-board-launch.ts",
    expectCompile: "fail",
    expectedCodes: PROPERTY_MISSING_CODES,
    description: "看板通用客户端 BoardApiClientBundle 上禁止存在 client.agents.launch",
    code: 'import type { BoardApiClientBundle } from "./api-client.ts";\nexport function bad(b: BoardApiClientBundle): unknown { return b.client.agents.launch; }\n',
  },
];
