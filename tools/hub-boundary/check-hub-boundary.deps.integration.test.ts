import { beforeAll, describe, expect, it } from "vitest";
import {
  cruiseTempWorkspace,
  initBaseCruiseOptions,
} from "../testing/fixtures/check-deps-fixture.ts";
import {
  DISPATCH_AND_EXIT_CASES,
  HUB_CLI_BOARD_AND_FRONT_GATE_CASES,
  PRIMITIVE_AND_STORAGE_CASES,
  type DepInjectionCase,
} from "./dep-injection-cases.ts";
import { HUB_BOUNDARY_DEPCRUISE_RULES } from "./depcruise-rules.ts";
import { HUB_BOUNDARY_FILES as F } from "./manifest.ts";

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

const ROUND2_HARDENING_CASES: readonly DepInjectionCase[] = [
  {
    rule: "hub-boundary-front-gate-store-allowlist",
    files: {
      "apps/server/src/adapters/front-gate/sqlite-front-gate-store.ts": "export const SqliteFrontGateRepo = 1;\n",
      [F.sqliteStorageCore]:
        'import { SqliteFrontGateRepo } from "./front-gate/sqlite-front-gate-store.ts"; export const fg = SqliteFrontGateRepo;\n',
    },
  },
  {
    rule: "hub-boundary-child-process-allowlist",
    files: {
      "apps/server/src/adapters/front-gate/outbound-types.ts":
        'export { spawn } from "node:child_process";\n',
    },
  },
  {
    rule: "hub-boundary-node-http-allowlist",
    files: {
      "apps/server/src/adapters/front-gate/outbound-types.ts":
        'export { request } from "node:https";\n',
    },
  },
  {
    rule: "hub-boundary-front-gate-adapters-allowlist",
    files: {
      "apps/server/src/adapters/front-gate/github-cli-adapter.ts": "export const gh = 1;\n",
      "apps/server/src/adapters/front-gate/outbound-types.ts":
        'export { gh } from "./github-cli-adapter.ts";\n',
    },
  },
  {
    rule: "hub-boundary-front-gate-store-allowlist",
    files: {
      "apps/server/src/adapters/front-gate/sqlite-front-gate-store.ts": "export const repo = 1;\n",
      "apps/server/src/adapters/front-gate/outbound-types.ts":
        'export { repo } from "./sqlite-front-gate-store.ts";\n',
    },
  },
  {
    rule: "hub-boundary-leak-scan-allowlist",
    files: {
      "apps/server/src/adapters/front-gate/outbound-types.ts":
        'export { scan } from "@orca-board/leak-scan";\n',
    },
  },
  {
    rule: "hub-boundary-child-process-allowlist",
    files: {
      "packages/leak-scan/src/index.ts":
        'import { spawn } from "node:child_process"; export const s = spawn;\n',
    },
  },
  {
    rule: "hub-boundary-node-http-allowlist",
    files: {
      "apps/server/src/service/bad-dns.ts":
        'import { lookup } from "node:dns"; import { createSocket } from "node:dgram"; export const x = [lookup, createSocket];\n',
    },
  },
  {
    rule: "hub-boundary-node-http-allowlist",
    files: {
      "apps/server/src/service/bad-undici.ts":
        'import { request } from "undici"; import webPush from "web-push"; export const x = [request, webPush];\n',
    },
  },
];

describe("ADR 0022 依赖图 30 条禁令逐条注入必红与后续功能预留正例", () => {
  const coveredRules = new Set<string>();

  it("底层原语与存储封装（8 条规则）逐条越界必红", async () => {
    const outcomes = await collectViolatedRules(PRIMITIVE_AND_STORAGE_CASES, coveredRules);
    expect(outcomes.every((o) => o.exitCode !== 0 && o.hits.includes(o.expected))).toBe(true);
  });

  it("派发口、交办人出口、组装模块与状态写入口（7 条规则）逐条越界必红", async () => {
    const outcomes = await collectViolatedRules(DISPATCH_AND_EXIT_CASES, coveredRules);
    expect(outcomes.every((o) => o.exitCode !== 0 && o.hits.includes(o.expected))).toBe(true);
  });

  it("中枢子目录、CLI、看板、前台与 leak-scan 边界（15 条规则）逐条越界必红且覆盖全集", async () => {
    const outcomes = await collectViolatedRules(HUB_CLI_BOARD_AND_FRONT_GATE_CASES, coveredRules);
    expect(outcomes.every((o) => o.exitCode !== 0 && o.hits.includes(o.expected))).toBe(true);
    const allRuleNames = new Set(HUB_BOUNDARY_DEPCRUISE_RULES.map((r) => r.name ?? ""));
    expect(coveredRules).toEqual(allRuleNames);
  });

  it("专项堵漏：sqlite-storage-core 挂前台写库、outbound-types 中转、leak-scan 非运行器起子进程与 dns/dgram/undici/web-push 均必红", async () => {
    const outcomes = await collectViolatedRules(ROUND2_HARDENING_CASES, new Set<string>());
    expect(outcomes.every((o) => o.exitCode !== 0 && o.hits.includes(o.expected))).toBe(true);
  });

  it("正例：#96 前台逐文件豁免、#110 查额度/起角色出口、#154 leak-scan 运行器与 *-assembly.ts 均放行", async () => {
    const outcome = await cruiseTempWorkspace({
      [F.leakScanGitleaksRunner]: 'import { spawn } from "node:child_process"; export const run = spawn;\n',
      [F.leakScanGitCommand]: 'import { spawn } from "node:child_process"; export const git = spawn;\n',
      "packages/leak-scan/src/testing/leak-scan.e2e-helper.ts": 'import { spawn } from "node:child_process"; export const helper = spawn;\n',
      "packages/leak-scan/src/index.ts": 'export { run } from "./leak-guard/gitleaks-runner.ts"; export { git } from "./git/git-command.ts";\n',
      "apps/server/src/adapters/account-pool-quota.ts": 'import { execFile } from "node:child_process"; export const probe = execFile;\n',
      "apps/server/src/adapters/front-gate/outbound-types.ts": "export type Ok = string;\n",
      "apps/server/src/adapters/front-gate/gitleaks-adapter.ts": 'import { spawn } from "node:child_process"; import type { Ok } from "./outbound-types.ts"; export const g = (x: Ok) => [spawn, x];\n',
      [F.frontGateMergePort]: 'import { spawn } from "node:child_process"; import type { Ok } from "./outbound-types.ts"; export const mergePort = (x: Ok) => [spawn, x];\n',
      "apps/server/src/adapters/front-gate/research-http-adapter.ts": 'import { request } from "node:https"; export const httpReq = request;\n',
      "apps/server/src/adapters/front-gate/create-front-gate-ports.ts": 'import { g } from "./gitleaks-adapter.ts"; import { httpReq } from "./research-http-adapter.ts"; export const ports = [g, httpReq];\n',
      "apps/server/src/adapters/front-gate/sqlite-front-gate-store.ts": 'import type { DatabaseSync } from "node:sqlite"; export type Db = DatabaseSync; export const SqliteFrontGateRepo = 1;\n',
      [F.sqliteMigrations]: 'import type { Db } from "./front-gate/sqlite-front-gate-store.ts"; export type M = Db;\n',
      [F.sqliteStoreBundle]: 'import { SqliteFrontGateRepo } from "./front-gate/sqlite-front-gate-store.ts"; export const fgRepo = SqliteFrontGateRepo;\n',
      "apps/server/src/service/front-gate/leak-scanner.ts": 'import { run } from "@orca-board/leak-scan"; export const scan = run;\n',
      [F.herdrDispatch]: "export const createHerdrDispatch = 1;\n",
      [F.hubRuntimeIndex]: "export const createRoleRuntime = 1;\n",
      "apps/server/src/service/owner-role-spawn-service.ts": 'import { createRoleRuntime } from "./hub/runtime/index.ts"; export const spawn = createRoleRuntime;\n',
      "apps/server/src/api/owner-role-spawn-route.ts": 'import { spawn } from "../service/owner-role-spawn-service.ts"; export const route = spawn;\n',
      "apps/server/src/api/front-gate-route.ts": "export const fgRoute = 1;\n",
      "apps/server/src/front-gate-assembly.ts": 'import { ports } from "./adapters/front-gate/create-front-gate-ports.ts"; import { mergePort } from "./adapters/front-gate/front-gate-merge-port.ts"; import { scan } from "./service/front-gate/leak-scanner.ts"; import { createHerdrDispatch } from "./adapters/herdr-dispatch.ts"; export const fg = [ports, mergePort, scan, createHerdrDispatch];\n',
      [F.serverIndex]: 'import { fg } from "./front-gate-assembly.ts"; import { fgRoute } from "./api/front-gate-route.ts"; import { route } from "./api/owner-role-spawn-route.ts"; export const boot = [fg, fgRoute, route];\n',
    });
    expect(outcome.result.summary.violations).toEqual([]);
    expect(outcome.exitCode).toBe(0);
  });
});
