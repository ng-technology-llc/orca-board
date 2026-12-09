// #240 验收预写：B①。在 apps/server/src/adapters/sqlite/ 下放一个引 node:sqlite 的 sqlite-*.ts，
// 依赖检查（check:deps 用的 .dependency-cruiser.mjs）、ADR 0022 检查（check:hub-boundary）、lint（真实 eslint.config.ts）全过；
// 同样的文件放到 adapters/ 下别的新文件夹（含在 sqlite/ 里再套一层），依赖检查必报 node:sqlite 白名单违规。
import { beforeAll, describe, expect, it } from "vitest";
import {
  REPO_ROOT,
  cruiseTempWorkspace,
  initBaseCruiseOptions,
} from "../testing/fixtures/check-deps-fixture.ts";
import {
  createSyntaxOnlyRepoEslint,
  lintRepoSnippetSyntaxOnly,
} from "../testing/fixtures/eslint-runner.ts";
import { formatHubBoundaryViolations, runHubBoundaryCheck } from "./check-hub-boundary.ts";

const SQLITE_ALLOWLIST_RULE = "hub-boundary-sqlite-allowlist";
const FIXTURE_FILE_NAME = "sqlite-acceptance-fixture.ts";
const SQLITE_FOLDER_FIXTURE = `apps/server/src/adapters/sqlite/${FIXTURE_FILE_NAME}`;
const FIXTURE_SOURCE = [
  'import { DatabaseSync } from "node:sqlite";',
  "",
  'const READ_VALUE_SQL = "SELECT value FROM acceptance_fixture_kv WHERE key = ?";',
  "",
  "export function openFixtureDb(file: string): DatabaseSync {",
  "  return new DatabaseSync(file);",
  "}",
  "",
  "export function readFixtureValue(db: DatabaseSync, key: string): unknown {",
  "  return db.prepare(READ_VALUE_SQL).get(key);",
  "}",
  "",
].join("\n");

const OTHER_NEW_FOLDERS = [
  "apps/server/src/adapters/storage/",
  "apps/server/src/adapters/sqlite-next/",
  "apps/server/src/adapters/sqlite/nested/",
] as const;

beforeAll(async () => {
  await initBaseCruiseOptions();
});

describe("#240 B① adapters/sqlite/ 下引 node:sqlite 的 sqlite-*.ts 三项检查全过", () => {
  it("#240 B①：依赖检查（check:deps）对 adapters/sqlite/ 下的这个文件零违规", async () => {
    const outcome = await cruiseTempWorkspace({ [SQLITE_FOLDER_FIXTURE]: FIXTURE_SOURCE });
    expect(outcome.result.summary.violations.map((v) => `${v.rule.name}: ${v.from} → ${v.to}`)).toEqual([]);
    expect(outcome.exitCode).toBe(0);
  });

  it("#240 B①：ADR 0022 检查（check:hub-boundary）在放开文件夹后的仓库上全过", async () => {
    const result = await runHubBoundaryCheck(REPO_ROOT);
    expect(formatHubBoundaryViolations(result.violations)).toBe("");
    expect(result.ok).toBe(true);
  });

  it("#240 B①：lint（真实 eslint 配置）对 adapters/sqlite/ 下的这个文件零报错", async () => {
    const ruleIds = await lintRepoSnippetSyntaxOnly(
      createSyntaxOnlyRepoEslint(),
      FIXTURE_SOURCE,
      SQLITE_FOLDER_FIXTURE,
    );
    expect(ruleIds).toEqual([]);
  });
});

describe("#240 B① 同样的文件放到 adapters/ 下别的新文件夹，依赖检查必报错", () => {
  it.each(OTHER_NEW_FOLDERS)("#240 B①：放到 %s 必报 hub-boundary-sqlite-allowlist", async (folder) => {
    const outcome = await cruiseTempWorkspace({ [`${folder}${FIXTURE_FILE_NAME}`]: FIXTURE_SOURCE });
    const hits = outcome.result.summary.violations.map((v) => v.rule.name);
    expect(hits).toContain(SQLITE_ALLOWLIST_RULE);
    expect(outcome.exitCode).not.toBe(0);
  });
});
