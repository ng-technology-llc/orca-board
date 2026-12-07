import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { REPO_ROOT } from "./check-deps-fixture.ts";
import { runHubBoundaryCheck } from "./check-hub-boundary.ts";
import {
  createSyntaxOnlyRepoEslint,
  lintRepoSnippetSyntaxOnly,
} from "./eslint-test-helpers.ts";
import { checkManifestExportsExist } from "./hub-boundary/export-check.ts";
import { HUB_BOUNDARY_FILES as F } from "./hub-boundary/manifest.ts";
import { runCapabilityTypeProbes } from "./hub-boundary/ts-probes.ts";

const syntaxEslint = createSyntaxOnlyRepoEslint();

describe("ADR 0022 存在性、导出与真实 tsconfig 编译探针（故意弄坏必红）", () => {
  it("真实仓库运行 runHubBoundaryCheck 全部通过；删导出或偷挂导出必红", async () => {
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
  });

  it("真实 tsconfig 探针反例：把受限方法加回公共客户端、公共存储或看板通用客户端，探针必红", async () => {
    const herdrTypesPath = join(REPO_ROOT, F.herdrTypes);
    const herdrTypesOrig = await readFile(herdrTypesPath, "utf8");
    const leakedHerdrTypes = herdrTypesOrig.replace(
      "export interface HerdrClientPort {",
      "export interface HerdrClientPort {\n  sendToTerminal(params: unknown): Promise<unknown>;",
    );
    expect(leakedHerdrTypes).not.toBe(herdrTypesOrig);

    const hubPortPath = join(REPO_ROOT, "apps/server/src/adapters/sqlite-hub-port.ts");
    const hubPortOrig = await readFile(hubPortPath, "utf8");
    const leakedHubPort = hubPortOrig.replace(
      "export interface HubStoragePort {",
      "export interface HubStoragePort {\n  updateWorkGroup(wg: unknown): unknown;",
    );
    expect(leakedHubPort).not.toBe(hubPortOrig);

    const boardClientPath = join(REPO_ROOT, F.boardApiClient);
    const boardClientOrig = await readFile(boardClientPath, "utf8");
    const leakedBoardClient = boardClientOrig.replace(
      "uploadImage: segment3Contract.agents.uploadImage,",
      "uploadImage: segment3Contract.agents.uploadImage,\n    sendMessage: segment3Contract.agents.sendMessage,",
    );
    expect(leakedBoardClient).not.toBe(boardClientOrig);

    const probeResult = runCapabilityTypeProbes(
      REPO_ROOT,
      new Map([
        [herdrTypesPath, leakedHerdrTypes],
        [hubPortPath, leakedHubPort],
        [boardClientPath, leakedBoardClient],
      ]),
    );
    expect(probeResult.ok).toBe(false);
    const scopes = probeResult.violations.map((v) => v.scope);
    expect(scopes).toContain("ts-probe:server-herdr-client-no-send");
    expect(scopes).toContain("ts-probe:server-hub-storage-no-update-wg");
    expect(scopes).toContain("ts-probe:board-client-no-send-message");
  });
});

describe("ADR 0022 两条纯 AST 语法规则在真实 eslint.config.ts 下的端到端生效校验", () => {
  it("真实 eslint 配置拦下派发口定时器、中枢 setInterval、非写入口状态表与动态 SQL", async () => {
    const dispatchTimerRules = await lintRepoSnippetSyntaxOnly(
      syntaxEslint,
      'import type { HerdrDispatchPort } from "../adapters/herdr-dispatch.ts";\nexport function bad(d: HerdrDispatchPort): void { setTimeout(() => { void d; }, 10); }\n',
      "apps/server/src/service/owner-send-service.ts",
    );
    expect(dispatchTimerRules).toContain("orca/no-hub-timer-dispatch");

    const hubIntervalRules = await lintRepoSnippetSyntaxOnly(
      syntaxEslint,
      "export function bad(): void { setInterval(() => { void 0; }, 1000); }\n",
      "apps/server/src/service/hub/hub-service.ts",
    );
    expect(hubIntervalRules).toContain("orca/no-hub-timer-dispatch");

    const hubTimeoutRules = await lintRepoSnippetSyntaxOnly(
      syntaxEslint,
      "export function ok(cb: () => void): void { setTimeout(cb, 10); }\n",
      "apps/server/src/service/hub/hub-types.ts",
    );
    expect(hubTimeoutRules).not.toContain("orca/no-hub-timer-dispatch");

    const sqlBypassRules = await lintRepoSnippetSyntaxOnly(
      syntaxEslint,
      'export function bad(db: { prepare: (s: string) => void }, tbl: string): void { db.prepare("SELECT * FROM hub_work_groups"); db.prepare(`UPDATE ${tbl} SET state = ?`); }\n',
      "apps/server/src/adapters/sqlite-hub-store.ts",
    );
    expect(sqlBypassRules).toContain("orca/no-hub-state-sql-bypass");

    const writerExemptRules = await lintRepoSnippetSyntaxOnly(
      syntaxEslint,
      'export function ok(db: { prepare: (s: string) => void }): void { db.prepare("SELECT * FROM hub_work_groups"); }\n',
      "apps/server/src/adapters/sqlite-hub-state-writer.ts",
    );
    expect(writerExemptRules).not.toContain("orca/no-hub-state-sql-bypass");
  });
});
