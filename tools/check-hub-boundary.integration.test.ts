import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { REPO_ROOT } from "./check-deps-fixture.ts";
import { runHubBoundaryCheck } from "./check-hub-boundary.ts";
import {
  createSyntaxOnlyRepoEslint,
  lintRepoSnippetSyntaxOnly,
} from "./eslint-test-helpers.ts";
import {
  checkManifestExportsExist,
  scanModuleExports,
} from "./hub-boundary/export-check.ts";
import { HUB_BOUNDARY_FILES as F } from "./hub-boundary/manifest.ts";
import { runCapabilityTypeProbes } from "./hub-boundary/ts-probes.ts";

const syntaxEslint = createSyntaxOnlyRepoEslint();

async function buildLeakedTypeProbeOverrides(): Promise<ReadonlyMap<string, string>> {
  const herdrTypesPath = join(REPO_ROOT, F.herdrTypes);
  const leakedHerdrTypes = (await readFile(herdrTypesPath, "utf8")).replace(
    "export interface HerdrClientPort {",
    "export interface HerdrClientPort {\n  sendToTerminal(params: unknown): Promise<unknown>;",
  );
  const hubPortPath = join(REPO_ROOT, "apps/server/src/adapters/sqlite-hub-port.ts");
  const leakedHubPort = (await readFile(hubPortPath, "utf8")).replace(
    "export interface HubStoragePort {",
    "export interface HubStoragePort {\n  updateWorkGroup(wg: unknown): unknown;",
  );
  const sqliteTypesPath = join(REPO_ROOT, "apps/server/src/adapters/sqlite-types.ts");
  const leakedSqliteTypes = (await readFile(sqliteTypesPath, "utf8")).replace(
    "export interface StoragePort {",
    "export interface StoragePort {\n  readonly frontGate: { approveBlockedItem: () => void };",
  );
  const sqliteStorePath = join(REPO_ROOT, F.sqliteStore);
  const leakedSqliteStore = `${await readFile(sqliteStorePath, "utf8")}\nexport * from "./sqlite-storage-core.ts";\n`;
  const orpcRouterPath = join(REPO_ROOT, F.orpcRouter);
  const leakedOrpcRouter = (await readFile(orpcRouterPath, "utf8")).replace(
    "uploadImage: segment3Contract.agents.uploadImage,",
    "uploadImage: segment3Contract.agents.uploadImage,\n    sendMessage: segment3Contract.agents.sendMessage,",
  );
  const boardClientPath = join(REPO_ROOT, F.boardApiClient);
  const leakedBoardClient = (await readFile(boardClientPath, "utf8")).replace(
    "uploadImage: segment3Contract.agents.uploadImage,",
    "uploadImage: segment3Contract.agents.uploadImage,\n    sendMessage: segment3Contract.agents.sendMessage,",
  );
  return new Map([
    [herdrTypesPath, leakedHerdrTypes],
    [hubPortPath, leakedHubPort],
    [sqliteTypesPath, leakedSqliteTypes],
    [sqliteStorePath, leakedSqliteStore],
    [orpcRouterPath, leakedOrpcRouter],
    [boardClientPath, leakedBoardClient],
  ]);
}

describe("ADR 0022 存在性、导出与真实 tsconfig 编译探针（故意弄坏必红）", () => {
  it("真实仓库运行 runHubBoundaryCheck 全部通过；删导出、偷挂导出或公共入口 export * 必红", async () => {
    const res = await runHubBoundaryCheck(REPO_ROOT);
    expect(res.violations).toEqual([]);
    expect(res.ok).toBe(true);

    const missingExportViolations = await checkManifestExportsExist(REPO_ROOT, [
      { file: F.herdrDispatch, exports: ["HerdrDispatchPort", "nonExistentExport"] },
    ]);
    expect(missingExportViolations.length).toBe(1);
    expect(missingExportViolations[0]?.message).toContain("nonExistentExport");

    const forbiddenExportViolations = await checkManifestExportsExist(REPO_ROOT, [
      { file: F.hubIndex, exports: ["createHubService"], forbiddenExports: ["createHubService"] },
    ]);
    expect(forbiddenExportViolations.length).toBe(1);
    expect(forbiddenExportViolations[0]?.message).toContain("违规导出");

    const starScan = scanModuleExports(
      F.sqliteStore,
      'export { createSqliteStore } from "./sqlite-store.ts";\nexport * from "./sqlite-storage-core.ts";\n',
    );
    expect(starScan.starReExports).toEqual(["./sqlite-storage-core.ts"]);
  });

  it("真实 tsconfig 探针反例：把受限方法加回公共客户端、公共存储、通用路由或重导出底层连接，探针必红", async () => {
    const probeResult = runCapabilityTypeProbes(
      REPO_ROOT,
      await buildLeakedTypeProbeOverrides(),
    );
    expect(probeResult.ok).toBe(false);
    const scopes = probeResult.violations.map((v) => v.scope);
    expect(scopes).toContain("ts-probe:server-herdr-client-no-send");
    expect(scopes).toContain("ts-probe:server-hub-storage-no-update-wg");
    expect(scopes).toContain("ts-probe:server-storage-no-front-gate");
    expect(scopes).toContain("ts-probe:server-sqlite-store-no-open-db");
    expect(scopes).toContain("ts-probe:server-sqlite-store-no-sqlite-storage");
    expect(scopes).toContain("ts-probe:server-orpc-router-no-send-message");
    expect(scopes).toContain("ts-probe:board-client-no-send-message");
  });
});

describe("ADR 0022 两条纯 AST 语法规则在真实 eslint.config.ts 下的端到端生效校验", () => {
  it("真实 eslint 配置拦下派发口定时器、中枢命名空间 setInterval、非 sqlite 辅助文件状态表与动态 SQL", async () => {
    const dispatchTimerRules = await lintRepoSnippetSyntaxOnly(
      syntaxEslint,
      'import type { HerdrDispatchPort } from "../adapters/herdr-dispatch.ts";\nexport function bad(d: HerdrDispatchPort): void { setTimeout(() => { void d; }, 10); }\n',
      "apps/server/src/service/owner-send-service.ts",
    );
    expect(dispatchTimerRules).toContain("orca/no-hub-timer-dispatch");

    const hubNamespaceIntervalRules = await lintRepoSnippetSyntaxOnly(
      syntaxEslint,
      'import * as timers from "node:timers";\nexport function bad(): void { const every = timers.setInterval; every(() => { void 0; }, 1000); }\n',
      "apps/server/src/service/hub/hub-service.ts",
    );
    expect(hubNamespaceIntervalRules).toContain("orca/no-hub-timer-dispatch");

    const hubTimeoutRules = await lintRepoSnippetSyntaxOnly(
      syntaxEslint,
      "export function ok(cb: () => void): void { setTimeout(cb, 10); }\n",
      "apps/server/src/service/hub/hub-types.ts",
    );
    expect(hubTimeoutRules).not.toContain("orca/no-hub-timer-dispatch");

    const helperBypassRules = await lintRepoSnippetSyntaxOnly(
      syntaxEslint,
      'export function bad(db: { prepare: (s: string) => void }, tbl: string): void { db.prepare("SELECT * FROM hub_work_groups"); db.prepare("UPDATE " + tbl + " SET state = ?"); }\n',
      "apps/server/src/adapters/hub-query-helper.ts",
    );
    expect(helperBypassRules).toContain("orca/no-hub-state-sql-bypass");

    const writerExemptRules = await lintRepoSnippetSyntaxOnly(
      syntaxEslint,
      'export function ok(db: { prepare: (s: string) => void }): void { db.prepare("SELECT * FROM hub_work_groups"); }\n',
      "apps/server/src/adapters/sqlite-hub-state-writer.ts",
    );
    expect(writerExemptRules).not.toContain("orca/no-hub-state-sql-bypass");
  });
});

describe("ADR 0018 / 0022 内置 ESLint 规则封堵全局 fetch / WebSocket 外发", () => {
  it("真实 eslint 配置用内置规则拦下服务端与 packages 里的全局 fetch / WebSocket，且精准豁免两处合法出口", async () => {
    const directFetch = await lintRepoSnippetSyntaxOnly(
      syntaxEslint,
      'export function bad(): Promise<unknown> { return fetch("https://example.com"); }\n',
      "apps/server/src/service/question-service.ts",
    );
    expect(directFetch).toContain("no-restricted-globals");

    const pkgFetch = await lintRepoSnippetSyntaxOnly(
      syntaxEslint,
      'export function bad(): Promise<unknown> { return fetch("https://example.com"); }\n',
      "packages/leak-scan/src/index.ts",
    );
    expect(pkgFetch).toContain("no-restricted-globals");

    const globalThisBypass = await lintRepoSnippetSyntaxOnly(
      syntaxEslint,
      'export function bad(): unknown { const { fetch: f } = globalThis; return [f, globalThis["WebSocket"], global.fetch]; }\n',
      "apps/server/src/service/question-service.ts",
    );
    expect(globalThisBypass).toContain("no-restricted-properties");

    const hookAllowed = await lintRepoSnippetSyntaxOnly(
      syntaxEslint,
      'export function ok(): Promise<unknown> { return fetch("http://127.0.0.1:8787/hook"); }\n',
      "apps/server/src/adapters/claude-permission-hook.ts",
    );
    expect(hookAllowed).not.toContain("no-restricted-globals");

    const researchAllowed = await lintRepoSnippetSyntaxOnly(
      syntaxEslint,
      'export function ok(): Promise<unknown> { return fetch("https://memos.example.com/api"); }\n',
      "apps/server/src/adapters/front-gate/research-http-adapter.ts",
    );
    expect(researchAllowed).not.toContain("no-restricted-globals");

    const propAccessAllowed = await lintRepoSnippetSyntaxOnly(
      syntaxEslint,
      "export function ok(app: { fetch: (r: Request) => unknown }, req: Request): unknown { return app.fetch(req); }\n",
      "apps/server/src/index.ts",
    );
    expect(propAccessAllowed).not.toContain("no-restricted-globals");
    expect(propAccessAllowed).not.toContain("no-restricted-properties");
  });
});
