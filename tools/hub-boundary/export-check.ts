import { readFile } from "node:fs/promises";
import { join } from "node:path";
import ts from "typescript";
import { formatUnknownError } from "../quality/check-shared.ts";
import {
  HUB_BOUNDARY_REQUIRED_EXPORTS,
  type RequiredFileExports,
} from "./manifest.ts";
import type { BoundaryViolation } from "./rule-integrity.ts";

interface ModuleExportScan {
  readonly names: ReadonlySet<string>;
  readonly starReExports: readonly string[];
}

function hasExportModifier(node: ts.Node): boolean {
  if (!ts.canHaveModifiers(node)) return false;
  const modifiers = ts.getModifiers(node);
  return modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword) ?? false;
}

function getNamedExportDeclarationName(stmt: ts.Statement): string | null {
  if (
    ts.isFunctionDeclaration(stmt) ||
    ts.isClassDeclaration(stmt) ||
    ts.isInterfaceDeclaration(stmt) ||
    ts.isTypeAliasDeclaration(stmt) ||
    ts.isEnumDeclaration(stmt)
  ) {
    return stmt.name?.text ?? null;
  }
  return null;
}

function collectExportDeclaration(
  stmt: ts.ExportDeclaration,
  names: Set<string>,
  starReExports: string[],
): void {
  const clause = stmt.exportClause;
  if (clause === undefined) {
    const target =
      stmt.moduleSpecifier !== undefined && ts.isStringLiteral(stmt.moduleSpecifier)
        ? stmt.moduleSpecifier.text
        : "<unknown>";
    starReExports.push(target);
    return;
  }
  if (ts.isNamedExports(clause)) {
    for (const el of clause.elements) names.add(el.name.text);
  }
}

function collectDeclarationExports(
  stmt: ts.Statement,
  names: Set<string>,
  starReExports: string[],
): void {
  if (ts.isExportDeclaration(stmt)) {
    collectExportDeclaration(stmt, names, starReExports);
    return;
  }
  if (!hasExportModifier(stmt)) return;
  const named = getNamedExportDeclarationName(stmt);
  if (named !== null) {
    names.add(named);
    return;
  }
  if (ts.isVariableStatement(stmt)) {
    for (const decl of stmt.declarationList.declarations) {
      if (ts.isIdentifier(decl.name)) names.add(decl.name.text);
    }
  }
}

export function scanModuleExports(
  filePath: string,
  sourceText: string,
): ModuleExportScan {
  const sf = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true);
  const names = new Set<string>();
  const starReExports: string[] = [];
  for (const stmt of sf.statements) {
    collectDeclarationExports(stmt, names, starReExports);
  }
  return { names, starReExports };
}

function validateSpecExports(
  spec: RequiredFileExports,
  scan: ModuleExportScan,
  violations: BoundaryViolation[],
): void {
  for (const reqName of spec.exports) {
    if (!scan.names.has(reqName)) {
      violations.push({
        scope: `exports:${spec.file}#${reqName}`,
        message: `"${spec.file}" 缺少能力边界规则点名的导出 "${reqName}"；若已改名请同步更新 tools/hub-boundary/manifest.ts（ADR 0022）。`,
      });
    }
  }
  const forbidden = spec.forbiddenExports ?? [];
  for (const forbiddenName of forbidden) {
    if (scan.names.has(forbiddenName)) {
      violations.push({
        scope: `exports:${spec.file}!${forbiddenName}`,
        message: `"${spec.file}" 违规导出了受限能力符号 "${forbiddenName}"，严禁将危险能力重新挂回公共出口（ADR 0022）。`,
      });
    }
  }
  if (forbidden.length > 0 && scan.starReExports.length > 0) {
    violations.push({
      scope: `exports:${spec.file}!export*`,
      message: `"${spec.file}" 是受能力边界约束的公共入口，禁止使用 "export * from"（检测到：${scan.starReExports.join("、")}），防止隐式重导出底层连接或受限能力；请改为显式具名导出（ADR 0022）。`,
    });
  }
}

export async function checkManifestExportsExist(
  repoRoot: string,
  specs: readonly RequiredFileExports[] = HUB_BOUNDARY_REQUIRED_EXPORTS,
): Promise<readonly BoundaryViolation[]> {
  const violations: BoundaryViolation[] = [];
  for (const spec of specs) {
    let sourceText: string;
    try {
      sourceText = await readFile(join(repoRoot, spec.file), "utf8");
    } catch (err: unknown) {
      violations.push({
        scope: `exports:${spec.file}`,
        message: `无法读取 "${spec.file}" 以核对能力导出（${formatUnknownError(err)}，ADR 0022）。`,
      });
      continue;
    }
    validateSpecExports(spec, scanModuleExports(spec.file, sourceText), violations);
  }
  return violations;
}
