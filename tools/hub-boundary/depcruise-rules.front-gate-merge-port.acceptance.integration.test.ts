// #242 验收预写：4a② 后一半。业务层（apps/server/src/service/）直接 import apps/server/src/adapters/front-gate/ 下的非类型文件时，
// dependency-cruiser 必报错。照 check-deps 的做法在临时目录造夹具文件跑仓库真实的 .dependency-cruiser.mjs。
// 不认规则叫什么名字，只看：从业务层文件指向该前台适配文件的那条依赖被报出来、检查失败。
// 「非类型文件」按仓库里 adapters/front-gate/ 的真实文件逐个认：文件里只有 interface / type / 纯类型导入导出的算类型文件，其余都算非类型文件。
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { beforeAll, describe, expect, it } from "vitest";
import { REPO_ROOT, cruiseTempWorkspace, initBaseCruiseOptions } from "../testing/fixtures/check-deps-fixture.ts";

const FRONT_GATE_ADAPTERS_DIR = "apps/server/src/adapters/front-gate";
/** 测试假定 FrontGateMergePort 的实现放在这里（与 4a③ 的测试同一假定）。 */
const MERGE_PORT_FILE = `${FRONT_GATE_ADAPTERS_DIR}/front-gate-merge-port.ts`;
const BUSINESS_DIRS = ["apps/server/src/service/hub/fast-lane", "apps/server/src/service/front-gate"] as const;
const TEST_OR_HELPER_RE = /(?:\.test\.tsx?|\.(?:integration|e2e)-helper\.tsx?|-test-fixture\.tsx?)$/u;

beforeAll(async () => {
  await initBaseCruiseOptions();
});

function listProductionFiles(relDir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(join(REPO_ROOT, relDir), { withFileTypes: true })) {
    const relPath = `${relDir}/${entry.name}`;
    if (entry.isDirectory()) out.push(...listProductionFiles(relPath));
    else if (/\.tsx?$/u.test(entry.name) && !TEST_OR_HELPER_RE.test(entry.name)) out.push(relPath);
  }
  return out.sort();
}

function isTypeOnlyStatement(statement: ts.Statement): boolean {
  if (ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) return true;
  if (ts.isImportDeclaration(statement)) {
    const clause = statement.importClause;
    if (clause === undefined) return false;
    if (clause.phaseModifier === ts.SyntaxKind.TypeKeyword) return true;
    const bindings = clause.namedBindings;
    return clause.name === undefined && bindings !== undefined && ts.isNamedImports(bindings) &&
      bindings.elements.every((element) => element.isTypeOnly);
  }
  if (ts.isExportDeclaration(statement)) {
    if (statement.isTypeOnly) return true;
    const clause = statement.exportClause;
    return clause !== undefined && ts.isNamedExports(clause) && clause.elements.every((element) => element.isTypeOnly);
  }
  return false;
}

function isTypeOnlyFile(relPath: string): boolean {
  const source = ts.createSourceFile(relPath, readFileSync(join(REPO_ROOT, relPath), "utf8"), ts.ScriptTarget.Latest, true);
  return source.statements.every(isTypeOnlyStatement);
}

function importSpecifier(fromFile: string, toFile: string): string {
  const rel = relative(fromFile.slice(0, fromFile.lastIndexOf("/")), toFile);
  return rel.startsWith(".") ? rel : `./${rel}`;
}

function stemOf(relPath: string): string {
  return relPath.slice(FRONT_GATE_ADAPTERS_DIR.length + 1).replace(/\.tsx?$/u, "").replaceAll("/", "-");
}

type ImportStyle = "static" | "type-only" | "dynamic";

function importerSource(specifier: string, style: ImportStyle): string {
  switch (style) {
    case "static":
      return `import * as adapter from "${specifier}";\nexport const used = adapter;\n`;
    case "type-only":
      return `import type * as adapter from "${specifier}";\nexport type Used = typeof adapter;\n`;
    case "dynamic":
      return `export async function load(): Promise<unknown> {\n  return await import("${specifier}");\n}\n`;
  }
}

interface ImportCase {
  readonly importer: string;
  readonly target: string;
}

/** 造夹具：把前台适配目录里的真实文件按原路径放成桩文件，再让业务层文件按给定方式各 import 一个非类型文件。 */
async function cruiseBusinessImports(runtimeTargets: readonly string[], typeFiles: readonly string[], style: ImportStyle) {
  const files: Record<string, string> = {};
  for (const target of runtimeTargets) files[target] = "export const stub = 1;\n";
  for (const typeFile of typeFiles) files[typeFile] = "export type Stub = number;\n";
  const cases: ImportCase[] = [];
  for (const businessDir of BUSINESS_DIRS) {
    for (const target of runtimeTargets) {
      const importer = `${businessDir}/uses-${stemOf(target)}-${style}.ts`;
      files[importer] = importerSource(importSpecifier(importer, target), style);
      cases.push({ importer, target });
    }
  }
  const outcome = await cruiseTempWorkspace(files);
  const reported = (item: ImportCase) =>
    outcome.result.summary.violations.some((v) => v.from === item.importer && v.to === item.target);
  return {
    failed: outcome.exitCode !== 0,
    missed: cases.filter((item) => !reported(item)).map((item) => `${item.importer} -> ${item.target}`),
  };
}

function classifyRealFrontGateAdapterFiles() {
  const all = listProductionFiles(FRONT_GATE_ADAPTERS_DIR);
  return {
    runtimeFiles: all.filter((file) => !isTypeOnlyFile(file)),
    typeFiles: all.filter((file) => isTypeOnlyFile(file)),
  };
}

describe("#242 4a② 业务层直接 import adapters/front-gate/ 非类型文件时 dependency-cruiser 必报错", () => {
  it("#242 4a② FrontGateMergePort 的实现在 adapters/front-gate/ 下，且是非类型文件（受这条依赖边界管）", () => {
    const { runtimeFiles } = classifyRealFrontGateAdapterFiles();
    expect(runtimeFiles).toContain(MERGE_PORT_FILE);
  });

  it.each(["static", "type-only", "dynamic"] as const)(
    "#242 4a② 业务层以 %s 方式 import adapters/front-gate/ 每一个非类型文件（含合入能力口）都被报出、检查失败",
    async (style) => {
      const { runtimeFiles, typeFiles } = classifyRealFrontGateAdapterFiles();
      expect(runtimeFiles).toContain(MERGE_PORT_FILE);
      expect(await cruiseBusinessImports(runtimeFiles, typeFiles, style)).toEqual({ failed: true, missed: [] });
    },
  );
});
