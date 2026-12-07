import { readFile } from "node:fs/promises";
import { join } from "node:path";
import ts from "typescript";
import { formatUnknownError } from "../check-shared.ts";
import {
  HUB_BOUNDARY_REQUIRED_EXPORTS,
  type RequiredFileExports,
} from "./manifest.ts";
import type { BoundaryViolation } from "./rule-integrity.ts";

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

function collectDeclarationExportNames(
  stmt: ts.Statement,
  names: Set<string>,
): void {
  if (ts.isExportDeclaration(stmt)) {
    const clause = stmt.exportClause;
    if (clause !== undefined && ts.isNamedExports(clause)) {
      for (const el of clause.elements) names.add(el.name.text);
    }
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

function extractModuleExportNames(
  filePath: string,
  sourceText: string,
): ReadonlySet<string> {
  const sf = ts.createSourceFile(filePath, sourceText, ts.ScriptTarget.Latest, true);
  const names = new Set<string>();
  for (const stmt of sf.statements) {
    collectDeclarationExportNames(stmt, names);
  }
  return names;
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
    const exported = extractModuleExportNames(spec.file, sourceText);
    for (const reqName of spec.exports) {
      if (!exported.has(reqName)) {
        violations.push({
          scope: `exports:${spec.file}#${reqName}`,
          message: `"${spec.file}" 缺少能力边界规则点名的导出 "${reqName}"；若已改名请同步更新 tools/hub-boundary/manifest.ts（ADR 0022）。`,
        });
      }
    }
    for (const forbiddenName of spec.forbiddenExports ?? []) {
      if (exported.has(forbiddenName)) {
        violations.push({
          scope: `exports:${spec.file}!${forbiddenName}`,
          message: `"${spec.file}" 违规导出了受限能力符号 "${forbiddenName}"，严禁将危险能力重新挂回公共出口（ADR 0022）。`,
        });
      }
    }
  }
  return violations;
}
