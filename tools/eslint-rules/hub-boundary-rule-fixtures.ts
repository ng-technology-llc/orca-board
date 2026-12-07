import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { RuleTester } from "@typescript-eslint/rule-tester";
import * as vitest from "vitest";

const STUB_FILES: Readonly<Record<string, string>> = {
  "env.d.ts": [
    "declare function setTimeout(cb: () => void, ms: number): number;",
    "declare function setInterval(cb: () => void, ms: number): number;",
    "declare const globalThis: { setTimeout: typeof setTimeout; setInterval: typeof setInterval; Reflect: typeof Reflect; Object: typeof Object };",
    'declare module "node:child_process" {',
    "  export function spawn(cmd: string, args?: readonly string[]): unknown;",
    "  export function execFile(cmd: string, args?: readonly string[]): unknown;",
    "  export function exec(cmd: string): unknown;",
    "}",
    'declare module "node:util" {',
    "  export function promisify<T>(fn: T): T;",
    "}",
    'declare module "node:sqlite" {',
    "  export class DatabaseSync {",
    "    prepare(sql: string): { run(...args: unknown[]): unknown; get(...args: unknown[]): unknown };",
    "    exec(sql: string): void;",
    "  }",
    "}",
    "",
  ].join("\n"),
  "apps/server/src/adapters/herdr-connection.ts": [
    "export interface HerdrConnection {",
    "  call(method: string, params: Record<string, unknown>): Promise<unknown>;",
    "  close(): Promise<void>;",
    "}",
    "",
  ].join("\n"),
  "apps/server/src/adapters/herdr-actions.ts": [
    'import type { HerdrConnection } from "./herdr-connection.ts";',
    "export function callSendToTerminal(conn: HerdrConnection, text: string): Promise<unknown> {",
    '  return conn.call("terminal.send", { text });',
    "}",
    "export function callRunTerminal(conn: HerdrConnection, argv: readonly string[]): Promise<unknown> {",
    '  return conn.call("terminal.run", { argv });',
    "}",
    "export function callReadTerminalScreen(conn: HerdrConnection): Promise<unknown> {",
    '  return conn.call("terminal.read", {});',
    "}",
    "",
  ].join("\n"),
  "apps/server/src/adapters/herdr-types.ts": [
    "export interface HerdrClientPort {",
    "  listTerminals(): Promise<unknown>;",
    "  execOnMachine(params: { readonly machineName: string; readonly argv: readonly string[]; readonly timeoutSeconds: number }): Promise<unknown>;",
    "  sendToTerminal?(params: { readonly terminal: string; readonly text: string }): Promise<unknown>;",
    "  runTerminal?(params: { readonly argv: readonly string[] }): Promise<unknown>;",
    "}",
    "",
  ].join("\n"),
  "apps/server/src/service/agent-action-service.ts": [
    "export interface AgentActionService {",
    "  sendMessage(input: { readonly text: string }): Promise<unknown>;",
    "  cleanupExpiredImagesOnce(): Promise<number>;",
    "}",
    "",
  ].join("\n"),
  "apps/server/src/service/agent-launch-service.ts": [
    "export interface AgentLaunchService {",
    "  launchAgent(input: { readonly provider: string }): Promise<unknown>;",
    "  close(): void;",
    "}",
    "",
  ].join("\n"),
  "apps/server/src/service/hub/hub-types.ts": [
    "export interface HubRoleRuntimePort {",
    "  dispatchWake(batch: { readonly wakeId: string }): Promise<{ readonly delivered: boolean }>;",
    "  respawnLostRole?(params: { readonly roleSlotKey: string }): Promise<unknown>;",
    "  getAgentRuntimeSnapshot(agentId: string): unknown;",
    "}",
    "",
  ].join("\n"),
  "apps/server/src/adapters/sqlite-hub-port.ts": [
    "export interface HubStoragePort {",
    "  getWorkGroup(id: string): unknown;",
    "  upsertWorkGroup(wg: { readonly id: string; readonly state: string }): unknown;",
    "  setWorkGroupQueueHalted(id: string, halted: boolean): void;",
    "  upsertSubTask(st: { readonly id: string; readonly state: string }): unknown;",
    "  upsertLiaison(l: { readonly id: string; readonly state: string }): unknown;",
    "  setLiaisonQueueHalted(id: string, halted: boolean): void;",
    "}",
    "",
  ].join("\n"),
  "apps/server/src/adapters/sqlite-hub-events-repo.ts": [
    'import type { HubStoragePort } from "./sqlite-hub-port.ts";',
    "export declare class SqliteHubEventsRepo implements HubStoragePort {",
    "  getWorkGroup(id: string): unknown;",
    "  upsertWorkGroup(wg: { readonly id: string; readonly state: string }): unknown;",
    "  setWorkGroupQueueHalted(id: string, halted: boolean): void;",
    "  upsertSubTask(st: { readonly id: string; readonly state: string }): unknown;",
    "  upsertLiaison(l: { readonly id: string; readonly state: string }): unknown;",
    "  setLiaisonQueueHalted(id: string, halted: boolean): void;",
    "}",
    "",
  ].join("\n"),
  "packages/contract/src/procedure.ts": [
    "export function defineProcedure<T>(meta: T): { input(): unknown; meta: T } {",
    "  return { input: () => undefined, meta };",
    "}",
    "",
  ].join("\n"),
};

const VIRTUAL_SAMPLE_FILES: readonly string[] = [
  "apps/server/src/adapters/project-resolver.ts",
  "apps/server/src/adapters/sqlite-hub-store.ts",
  "apps/server/src/adapters/sqlite-store.ts",
  "apps/server/src/api/orpc-router.ts",
  "apps/server/src/service/board-service.ts",
  "apps/server/src/service/question-service.ts",
  "apps/server/src/service/hub/hub-executor.ts",
  "apps/server/src/service/hub/hub-executor-actions.ts",
  "apps/server/src/service/hub/hub-executor-wake.ts",
  "apps/server/src/service/hub/hub-processor.ts",
  "apps/server/src/service/hub/hub-processor-state.ts",
  "apps/server/src/service/hub/hub-reconciler.ts",
  "apps/server/src/service/hub/hub-service.ts",
  "apps/board/src/board-view.ts",
  "apps/board/src/use-board-effects.ts",
  "apps/board/src/use-composer.ts",
  "packages/contract/src/segment3-contract.ts",
  "packages/contract/src/segment5-contract.ts",
];

export interface HubBoundaryRuleFixture {
  readonly dir: string;
  readonly ruleTester: RuleTester;
  readonly file: (relPath: string) => string;
}

export function createHubBoundaryRuleFixture(prefix: string): HubBoundaryRuleFixture {
  RuleTester.afterAll = vitest.afterAll;
  RuleTester.it = vitest.it;
  RuleTester.itOnly = vitest.it.only;
  RuleTester.describe = vitest.describe;

  const dir = mkdtempSync(join(tmpdir(), prefix));
  for (const [relPath, content] of Object.entries(STUB_FILES)) {
    const fullPath = join(dir, relPath);
    mkdirSync(dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, content, "utf8");
  }
  for (const relPath of VIRTUAL_SAMPLE_FILES) {
    const fullPath = join(dir, relPath);
    mkdirSync(dirname(fullPath), { recursive: true });
    writeFileSync(fullPath, "export {};\n", "utf8");
  }

  const tsconfigPath = join(dir, "tsconfig.json");
  writeFileSync(
    tsconfigPath,
    JSON.stringify({
      compilerOptions: {
        strict: true,
        noEmit: true,
        target: "ES2022",
        module: "NodeNext",
        moduleResolution: "NodeNext",
        lib: ["ES2022"],
        types: [],
      },
      include: ["env.d.ts", "apps/**/*.ts", "packages/**/*.ts"],
    }),
    "utf8",
  );

  vitest.afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  const ruleTester = new RuleTester({
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: dir,
      },
    },
  });

  return {
    dir,
    ruleTester,
    file: (relPath: string): string => join(dir, relPath),
  };
}
