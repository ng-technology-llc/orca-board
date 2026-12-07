import { beforeAll, describe, expect, it } from "vitest";
import {
  cruiseTempWorkspace,
  initBaseCruiseOptions,
} from "./check-deps-fixture.ts";
import {
  DISPATCH_AND_EXIT_CASES,
  HUB_CLI_BOARD_AND_FRONT_GATE_CASES,
  PRIMITIVE_AND_STORAGE_CASES,
  type DepInjectionCase,
} from "./hub-boundary/dep-injection-cases.ts";
import { HUB_BOUNDARY_DEPCRUISE_RULES } from "./hub-boundary/depcruise-rules.ts";
import { HUB_BOUNDARY_FILES as F } from "./hub-boundary/manifest.ts";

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

describe("ADR 0022 依赖图 29 条禁令逐条注入必红与后续功能预留正例", () => {
  const coveredRules = new Set<string>();

  it("底层原语与存储封装（8 条规则）逐条越界必红", async () => {
    const outcomes = await collectViolatedRules(PRIMITIVE_AND_STORAGE_CASES, coveredRules);
    expect(outcomes.every((o) => o.exitCode !== 0 && o.hits.includes(o.expected))).toBe(true);
  });

  it("派发口、交办人出口、组装模块与状态写入口（7 条规则）逐条越界必红", async () => {
    const outcomes = await collectViolatedRules(DISPATCH_AND_EXIT_CASES, coveredRules);
    expect(outcomes.every((o) => o.exitCode !== 0 && o.hits.includes(o.expected))).toBe(true);
  });

  it("中枢子目录、CLI、看板与前台边界（14 条规则）逐条越界必红且覆盖全集", async () => {
    const outcomes = await collectViolatedRules(HUB_CLI_BOARD_AND_FRONT_GATE_CASES, coveredRules);
    expect(outcomes.every((o) => o.exitCode !== 0 && o.hits.includes(o.expected))).toBe(true);
    const allRuleNames = new Set(HUB_BOUNDARY_DEPCRUISE_RULES.map((r) => r.name ?? ""));
    expect(coveredRules).toEqual(allRuleNames);
  });

  it("正例：#96 前台、#110 查额度/起角色出口、#154 packages/leak-scan 与 *-assembly.ts 预留路径均放行", async () => {
    const outcome = await cruiseTempWorkspace({
      "packages/leak-scan/src/gitleaks.ts": 'import { execFile } from "node:child_process"; export const run = execFile;\n',
      "apps/server/src/adapters/account-pool-quota.ts": 'import { execFile } from "node:child_process"; export const probe = execFile;\n',
      "apps/server/src/adapters/front-gate/gitleaks-adapter.ts": 'import { execFile } from "node:child_process"; import { request } from "node:https"; export const x = [execFile, request];\n',
      "apps/server/src/adapters/front-gate/sqlite-front-gate-store.ts": 'import type { DatabaseSync } from "node:sqlite"; export type Db = DatabaseSync;\n',
      [F.sqliteMigrations]: 'import type { Db } from "./front-gate/sqlite-front-gate-store.ts"; export type M = Db;\n',
      [F.herdrDispatch]: "export const createHerdrDispatch = 1;\n",
      [F.hubRuntimeIndex]: "export const createRoleRuntime = 1;\n",
      "apps/server/src/service/owner-role-spawn-service.ts": 'import { createRoleRuntime } from "./hub/runtime/index.ts"; export const spawn = createRoleRuntime;\n',
      "apps/server/src/api/owner-role-spawn-route.ts": 'import { spawn } from "../service/owner-role-spawn-service.ts"; export const route = spawn;\n',
      "apps/server/src/api/front-gate-route.ts": "export const fgRoute = 1;\n",
      "apps/server/src/front-gate-assembly.ts": 'import { x } from "./adapters/front-gate/gitleaks-adapter.ts"; import { createHerdrDispatch } from "./adapters/herdr-dispatch.ts"; export const fg = [x, createHerdrDispatch];\n',
      [F.serverIndex]: 'import { fg } from "./front-gate-assembly.ts"; import { fgRoute } from "./api/front-gate-route.ts"; import { route } from "./api/owner-role-spawn-route.ts"; export const boot = [fg, fgRoute, route];\n',
    });
    expect(outcome.result.summary.violations).toEqual([]);
    expect(outcome.exitCode).toBe(0);
  });
});
