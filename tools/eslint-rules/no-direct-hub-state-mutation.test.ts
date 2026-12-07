import { createHubBoundaryRuleFixture } from "./hub-boundary-rule-fixtures.ts";
import { noDirectHubStateMutationRule } from "./no-direct-hub-state-mutation.ts";

const fx = createHubBoundaryRuleFixture("orca-hub-state-rule-");

const IMP_PORT = 'import type { HubStoragePort } from "../../adapters/sqlite-hub-port.ts";\n';
const IMP_PORT_SVC = 'import type { HubStoragePort } from "../adapters/sqlite-hub-port.ts";\n';
const IMP_DB = 'import type { DatabaseSync } from "node:sqlite";\n';

fx.ruleTester.run("no-direct-hub-state-mutation", noDirectHubStateMutationRule, {
  valid: [
    // 普通字符串含 SQL 与括号、只读查询不误报
    {
      filename: fx.file("apps/server/src/service/board-service.ts"),
      code: `${IMP_PORT_SVC}export function readOnly(s: HubStoragePort): unknown { const doc = "UPDATE hub_work_groups SET state = 'done' (example)"; void doc; return s.getWorkGroup("wg:1"); }`,
    },
    // 中枢处理循环合法写入工作组与小工单状态
    {
      filename: fx.file("apps/server/src/service/hub/hub-processor.ts"),
      code: `${IMP_PORT}export function handleDisband(s: HubStoragePort): void { s.upsertWorkGroup({ id: "wg:1", state: "disbanded" }); s.setWorkGroupQueueHalted("wg:1", true); }`,
    },
    {
      filename: fx.file("apps/server/src/service/hub/hub-processor-state.ts"),
      code: `${IMP_PORT}export function writeState(s: HubStoragePort): void { s.upsertWorkGroup({ id: "wg:1", state: "executing" }); s.upsertSubTask({ id: "st:1", state: "working" }); s.upsertLiaison({ id: "p:1", state: "active" }); }`,
    },
    // HubService 一对一初始建行合法放行
    {
      filename: fx.file("apps/server/src/service/hub/hub-service.ts"),
      code: `${IMP_PORT}export class HubServiceImpl { constructor(private readonly s: HubStoragePort) {} initWorkGroup(): unknown { return this.s.upsertWorkGroup({ id: "wg:1", state: "awaiting_plan" }); } initSubTask(): unknown { return this.s.upsertSubTask({ id: "st:1", state: "queued" }); } initLiaison(): unknown { return this.s.upsertLiaison({ id: "p:1", state: "active" }); } }`,
    },
    // 底层存储适配器 SQL 合法操作（events-repo 写状态表、其他适配器只读状态表或写其他表）
    {
      filename: fx.file("apps/server/src/adapters/sqlite-hub-events-repo.ts"),
      code: `${IMP_DB}export function save(db: DatabaseSync): void { db.prepare("UPDATE hub_work_groups SET state = ? WHERE work_group_id = ?").run("done", "wg:1"); }`,
    },
    {
      filename: fx.file("apps/server/src/adapters/sqlite-hub-store.ts"),
      code: [
        'import type { SqliteHubEventsRepo } from "./sqlite-hub-events-repo.ts";',
        'export class SqliteHubRepo { constructor(private readonly e: SqliteHubEventsRepo) {} upsertWorkGroup(wg: { readonly id: string; readonly state: string }): unknown { return this.e.upsertWorkGroup(wg); } }',
      ].join("\n"),
    },
    {
      filename: fx.file("apps/server/src/adapters/sqlite-store.ts"),
      code: `${IMP_DB}export function readWg(db: DatabaseSync): unknown { return db.prepare("SELECT * FROM hub_work_groups WHERE work_group_id = ?").get("wg:1"); }`,
    },
  ],
  invalid: [
    // 绕法 1：执行器、对齐器、其他业务服务直接改工作组/小工单/对接状态
    {
      filename: fx.file("apps/server/src/service/hub/hub-executor.ts"),
      code: `${IMP_PORT}export function bad(s: HubStoragePort): unknown { return s.upsertWorkGroup({ id: "wg:1", state: "completed" }); }`,
      errors: [{ messageId: "unauthorizedHubStateMutation", data: { method: "upsertWorkGroup" } }],
    },
    {
      filename: fx.file("apps/server/src/service/hub/hub-reconciler.ts"),
      code: `${IMP_PORT}export function bad(s: HubStoragePort): unknown { return s.upsertSubTask({ id: "st:1", state: "merged" }); }`,
      errors: [{ messageId: "unauthorizedHubStateMutation", data: { method: "upsertSubTask" } }],
    },
    {
      filename: fx.file("apps/server/src/service/board-service.ts"),
      code: `${IMP_PORT_SVC}export function bad(s: HubStoragePort): void { s.setWorkGroupQueueHalted("wg:1", false); }`,
      errors: [{ messageId: "unauthorizedHubStateMutation", data: { method: "setWorkGroupQueueHalted" } }],
    },
    // 绕法 2：hub-service.ts 非 init 方法或交叉调别的 upsert（非整文件白名单）
    {
      filename: fx.file("apps/server/src/service/hub/hub-service.ts"),
      code: `${IMP_PORT}export class HubServiceImpl { constructor(private readonly s: HubStoragePort) {} drain(): unknown { return this.s.upsertWorkGroup({ id: "wg:1", state: "completed" }); } }`,
      errors: [{ messageId: "unauthorizedHubStateMutation", data: { method: "upsertWorkGroup" } }],
    },
    {
      filename: fx.file("apps/server/src/service/hub/hub-service.ts"),
      code: `${IMP_PORT}export class HubServiceImpl { constructor(private readonly s: HubStoragePort) {} initWorkGroup(): unknown { return this.s.upsertSubTask({ id: "st:1", state: "merged" }); } }`,
      errors: [{ messageId: "unauthorizedHubStateMutation", data: { method: "upsertSubTask" } }],
    },
    // 绕法 3：解构重命名、变量别名、对象展开复制
    {
      filename: fx.file("apps/server/src/service/hub/hub-executor.ts"),
      code: `${IMP_PORT}export function bad(s: HubStoragePort): unknown { const { upsertSubTask: mutate } = s; return mutate({ id: "st:1", state: "merged" }); }`,
      errors: [{ messageId: "unauthorizedHubStateMutation", data: { method: "upsertSubTask" } }],
    },
    {
      filename: fx.file("apps/server/src/service/hub/hub-executor.ts"),
      code: `${IMP_PORT}export function bad(s: HubStoragePort): unknown { const copy = { ...s }; return copy.upsertLiaison({ id: "p:1", state: "halted" }); }`,
      errors: [{ messageId: "unauthorizedHubStateMutation", data: { method: "upsertLiaison" } }],
    },
    // 绕法 4：字符串拼接计算属性、动态属性名、Reflect.get、Object.entries
    {
      filename: fx.file("apps/server/src/service/hub/hub-executor.ts"),
      code: `${IMP_PORT}export function bad(s: HubStoragePort): unknown { return s["upsert" + "WorkGroup"]({ id: "wg:1", state: "completed" }); }`,
      errors: [{ messageId: "unauthorizedHubStateMutation", data: { method: "upsertWorkGroup" } }],
    },
    {
      filename: fx.file("apps/server/src/service/hub/hub-executor.ts"),
      code: `${IMP_PORT}export function bad(s: HubStoragePort, k: string): unknown { return (s as Record<string, unknown>)[k]; }`,
      errors: [{ messageId: "dynamicHubStoreAccess", data: { target: "HubStoragePort" } }],
    },
    {
      filename: fx.file("apps/server/src/service/hub/hub-executor.ts"),
      code: `${IMP_PORT}export function bad(s: HubStoragePort): unknown { return Reflect.get(s, "setLiaisonQueueHalted"); }`,
      errors: [{ messageId: "unauthorizedHubStateMutation", data: { method: "setLiaisonQueueHalted" } }],
    },
    {
      filename: fx.file("apps/server/src/service/hub/hub-executor.ts"),
      code: `${IMP_PORT}export function bad(s: HubStoragePort): unknown { return Object.entries(s); }`,
      errors: [{ messageId: "dynamicHubStoreAccess", data: { target: "HubStoragePort" } }],
    },
    // 绕法 5：绕过 HubStoragePort 直接经 DatabaseSync 写 SQL 改状态表
    {
      filename: fx.file("apps/server/src/service/hub/hub-executor.ts"),
      code: `${IMP_DB}export function bad(db: DatabaseSync): void { db.prepare("UPDATE hub_work_groups SET state = 'completed'").run(); }`,
      errors: [{ messageId: "directHubStateSqlMutation" }],
    },
    {
      filename: fx.file("apps/server/src/adapters/sqlite-store.ts"),
      code: `${IMP_DB}export function bad(db: DatabaseSync): void { db.exec("INSERT INTO hub_sub_tasks (work_group_id) VALUES ('wg:1')"); }`,
      errors: [{ messageId: "directHubStateSqlMutation" }],
    },
    // 绕法 6：动态表名模板 SQL、解构/别名提取 db.prepare、Reflect.get(db, "exec")
    {
      filename: fx.file("apps/server/src/service/hub/hub-executor.ts"),
      code: `${IMP_DB}export function bad(db: DatabaseSync, tbl: string): void { db.prepare(\`UPDATE \${tbl} SET state = 'done'\`).run(); }`,
      errors: [{ messageId: "dynamicHubStateSql" }],
    },
    {
      filename: fx.file("apps/server/src/service/hub/hub-executor.ts"),
      code: `${IMP_DB}export function bad(db: DatabaseSync): unknown { const { prepare: p } = db; return p; }`,
      errors: [{ messageId: "dynamicHubStateSql" }],
    },
    {
      filename: fx.file("apps/server/src/service/hub/hub-executor.ts"),
      code: `${IMP_DB}export function bad(db: DatabaseSync): unknown { return Reflect.get(db, "exec"); }`,
      errors: [{ messageId: "dynamicHubStoreAccess", data: { target: "DatabaseSync" } }],
    },
  ],
});
