import { resolve } from "node:path";
import eslintReact from "@eslint-react/eslint-plugin";
import { ESLint } from "eslint";
import tseslint from "typescript-eslint";
import { expect, it } from "vitest";
import {
  REPO_ROOT,
  lintMinimalTypedRepoSamples,
  type MinimalTypedRepoEntry,
} from "./eslint-test-helpers.ts";

const SUPPORT_FILES: readonly MinimalTypedRepoEntry[] = [
  {
    relativePath: "env.d.ts",
    code: [
      "declare function setTimeout(cb: () => void, ms: number): number;",
      "declare function setInterval(cb: () => void, ms: number): number;",
      'declare module "node:child_process" { export function spawn(cmd: string, args?: readonly string[]): unknown; }',
      'declare module "node:sqlite" { export class DatabaseSync { prepare(sql: string): { run(...args: unknown[]): unknown }; exec(sql: string): void; } }',
      "",
    ].join("\n"),
  },
  {
    relativePath: "apps/server/src/adapters/herdr-connection.ts",
    code: "export interface HerdrConnection { call(method: string, params: Record<string, unknown>): Promise<unknown>; }\n",
  },
  {
    relativePath: "apps/server/src/adapters/herdr-actions.ts",
    code: [
      'import type { HerdrConnection } from "./herdr-connection.ts";',
      'export function callSendToTerminal(conn: HerdrConnection, text: string): Promise<unknown> { return conn.call("terminal.send", { text }); }',
      "",
    ].join("\n"),
  },
  {
    relativePath: "apps/server/src/adapters/herdr-types.ts",
    code: [
      "export interface HerdrClientPort {",
      "  listTerminals(): Promise<unknown>;",
      "  sendToTerminal?(params: { readonly terminal: string; readonly text: string }): Promise<unknown>;",
      "  runTerminal?(params: { readonly argv: readonly string[] }): Promise<unknown>;",
      "}",
      "",
    ].join("\n"),
  },
  {
    relativePath: "apps/server/src/service/agent-action-service.ts",
    code: "export interface AgentActionService { sendMessage(input: { readonly text: string }): Promise<unknown>; }\n",
  },
  {
    relativePath: "apps/server/src/adapters/sqlite-hub-port.ts",
    code: [
      "export interface HubStoragePort {",
      "  getWorkGroup(id: string): unknown;",
      "  upsertWorkGroup(wg: { readonly id: string; readonly state: string }): unknown;",
      "  upsertSubTask(st: { readonly id: string; readonly state: string }): unknown;",
      "}",
      "",
    ].join("\n"),
  },
];

it("真实 eslint.config.ts：AI 发话/启动的别名、解构、动态属性、定时器与非授权调用方绕过全部必红，合法出口与含括号字符串放行", async () => {
  const results = await lintMinimalTypedRepoSamples({
    supportFiles: SUPPORT_FILES,
    targets: [
      {
        relativePath: "apps/server/src/service/bad-bypasses.ts",
        code: [
          'import { spawn as launchBin } from "node:child_process";',
          'import { callSendToTerminal as sneakSend } from "../adapters/herdr-actions.ts";',
          'import type { HerdrConnection } from "../adapters/herdr-connection.ts";',
          'import type { HerdrClientPort } from "../adapters/herdr-types.ts";',
          'import type { AgentActionService } from "./agent-action-service.ts";',
          "export function attemptBypasses(c: HerdrClientPort, conn: HerdrConnection, a: AgentActionService, dynKey: string): readonly unknown[] {",
          "  const { sendToTerminal: extracted } = c;",
          '  const byConcat = c["run" + "Terminal"];',
          "  const byReflect = Reflect.get(c, dynKey);",
          '  const byService = a.sendMessage({ text: "bypass" });',
          '  const byProc = launchBin("claude", ["-p", "hi"]);',
          '  const byAlias = sneakSend(conn, "hi");',
          "  setInterval(() => { void extracted?.({ terminal: 't1', text: 'tick' }); }, 1000);",
          "  return [byConcat, byReflect, byService, byProc, byAlias];",
          "}",
          "",
        ].join("\n"),
      },
      {
        relativePath: "apps/server/src/service/good-strings.ts",
        code: [
          'import type { HerdrClientPort } from "../adapters/herdr-types.ts";',
          "export async function safeLookup(c: HerdrClientPort): Promise<unknown> {",
          '  const msg = "Never call sendToTerminal() or runTerminal() outside hub";',
          "  if (msg.length === 0) return null;",
          "  return c.listTerminals();",
          "}",
          "",
        ].join("\n"),
      },
      {
        relativePath: "apps/server/src/service/allowed.test.ts",
        code: [
          'import type { HerdrClientPort } from "../adapters/herdr-types.ts";',
          "export function helperForTests(c: HerdrClientPort): unknown {",
          '  return c.sendToTerminal?.({ terminal: "t1", text: "test" });',
          "}",
          "",
        ].join("\n"),
      },
    ],
  });

  const bypassRules = (results[0] ?? []).filter((m) => m.ruleId === "orca/no-non-hub-ai-dispatch");
  expect(bypassRules.length).toBeGreaterThanOrEqual(7);
  expect((results[1] ?? []).filter((m) => m.ruleId === "orca/no-non-hub-ai-dispatch")).toEqual([]);
  expect((results[2] ?? []).filter((m) => m.ruleId === "orca/no-non-hub-ai-dispatch")).toEqual([]);
});

it("真实 eslint.config.ts：非中枢处理循环改工作组/小工单状态（直接、解构、动态属性、直接 SQL）全部必红，且禁行内注释豁免", async () => {
  const results = await lintMinimalTypedRepoSamples({
    supportFiles: SUPPORT_FILES,
    targets: [
      {
        relativePath: "apps/server/src/service/hub/hub-executor-bad.ts",
        code: [
          'import type { DatabaseSync } from "node:sqlite";',
          'import type { HubStoragePort } from "../../adapters/sqlite-hub-port.ts";',
          "export function attemptMutations(store: HubStoragePort, db: DatabaseSync, dynKey: string): readonly unknown[] {",
          "  // eslint-disable-next-line orca/no-direct-hub-state-mutation",
          '  const direct = store.upsertWorkGroup({ id: "wg:1", state: "completed" });',
          "  const { upsertSubTask: sneak } = store;",
          "  const viaReflect = Reflect.get(store, dynKey);",
          '  db.prepare("UPDATE hub_work_groups SET state = \'completed\'").run();',
          "  return [direct, sneak, viaReflect];",
          "}",
          "",
        ].join("\n"),
      },
      {
        relativePath: "apps/server/src/service/hub/hub-processor.ts",
        code: [
          'import type { HubStoragePort } from "../../adapters/sqlite-hub-port.ts";',
          "export function legalProcessorWrite(store: HubStoragePort): unknown {",
          '  return store.upsertWorkGroup({ id: "wg:1", state: "executing" });',
          "}",
          "",
        ].join("\n"),
      },
    ],
  });

  const stateErrors = (results[0] ?? []).filter(
    (m) => m.ruleId === "orca/no-direct-hub-state-mutation",
  );
  expect(stateErrors).toHaveLength(4);
  expect((results[0] ?? []).some((m) => m.ruleId === "fatal" || m.message.includes("Inline configuration"))).toBe(true);
  expect(
    (results[1] ?? []).filter((m) => m.ruleId === "orca/no-direct-hub-state-mutation"),
  ).toEqual([]);
});

it("缺失 TypeScript 类型服务时两条中枢边界规则必须报错，不得悄悄跳过", async () => {
  const untyped = new ESLint({
    overrideConfig: [
      tseslint.configs.disableTypeChecked,
      {
        files: ["apps/board/**/*.{ts,tsx}"],
        ...eslintReact.configs["disable-type-checked"],
      },
    ],
  });
  await expect(
    untyped.lintText("export function probe(): number { return 1; }\n", {
      filePath: resolve(REPO_ROOT, "apps/server/src/service/probe.ts"),
    }),
  ).rejects.toThrow(/type information/iu);
});
