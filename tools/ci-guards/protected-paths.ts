import { parseJson } from "@orca-board/contract";
import { z } from "zod";
import { compareCodeUnitOrder, formatUnknownError } from "../check-shared.ts";

export const CHECK_ADJUSTMENT_LABEL = "check-adjustment";

export type ProtectedPathClassification =
  | { readonly kind: "none" }
  | { readonly kind: "full"; readonly category: string }
  | { readonly kind: "package-json-scripts" }
  | { readonly kind: "pnpm-workspace" };

export interface PackageJsonDiffInput {
  readonly path: string;
  readonly baseContent: string | null;
  readonly headContent: string | null;
}

export interface ProtectedPathViolation {
  readonly code: "protected_file_modified" | "protected_package_scripts_modified";
  readonly path: string;
  readonly message: string;
}

const WORKSPACE_PACKAGE_JSON_RE = /^(?:apps|packages)\/[^/]+\/package\.json$/u;
const DEPENDENCY_SECTIONS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
] as const;
const FORBIDDEN_LOCAL_DEP_RE = /^(?:file|link):/iu;

const PackageJsonObjectSchema = z.record(z.string(), z.unknown());
const StringRecordSchema = z.record(z.string(), z.string());

function getBasename(filePath: string): string {
  const slashIdx = filePath.lastIndexOf("/");
  return slashIdx === -1 ? filePath : filePath.slice(slashIdx + 1);
}

/**
 * 按 ADR 0012「防止把检查改松」对仓库相对路径进行受保护分类。
 * 根 package.json 整文件受保护；仅子包 apps/* 和 packages/* 的 package.json 按字段受保护；
 * pnpm-workspace.yaml 按字段受保护（仅允许 catalog 新增精确 SemVer 条目）。
 */
export function classifyProtectedPath(
  filePath: string,
): ProtectedPathClassification {
  if (filePath === "package.json") {
    return {
      kind: "full",
      category: "根 package.json（全仓工具依赖、脚本、engines 与 pnpm 配置）",
    };
  }
  if (WORKSPACE_PACKAGE_JSON_RE.test(filePath)) {
    return { kind: "package-json-scripts" };
  }
  if (filePath === "pnpm-workspace.yaml") {
    return { kind: "pnpm-workspace" };
  }
  const baseName = getBasename(filePath);
  if (baseName === "package.json") {
    return { kind: "full", category: "非受管路径的 package.json" };
  }
  if (filePath.startsWith(".github/")) {
    return { kind: "full", category: "CI 工作流与 GitHub 配置（.github/）" };
  }
  if (filePath.startsWith(".githooks/")) {
    return { kind: "full", category: "Git 钩子（.githooks/）" };
  }
  if (filePath.startsWith("tools/")) {
    return { kind: "full", category: "仓库检查脚本与工具（tools/）" };
  }
  if (
    /^eslint\.config\.[^/]+$/u.test(baseName) ||
    /^\.eslintrc(?:\.[^/]+)?$/u.test(baseName)
  ) {
    return { kind: "full", category: "ESLint 配置" };
  }
  if (/^tsconfig[^/]*\.json$/u.test(baseName)) {
    return { kind: "full", category: "TypeScript 编译配置（tsconfig*.json）" };
  }
  if (/^vitest\.config\.[^/]+$/u.test(baseName)) {
    return { kind: "full", category: "Vitest 测试配置" };
  }
  if (baseName === ".npmrc") {
    return { kind: "full", category: "依赖与供应链配置（.npmrc）" };
  }
  if (/^\.dependency-cruiser\.[^/]+$/u.test(baseName)) {
    return { kind: "full", category: "模块边界检查配置（.dependency-cruiser.*）" };
  }
  if (baseName === ".gitleaks.toml" || baseName === ".gitleaksignore") {
    return { kind: "full", category: "防泄露检查配置（.gitleaks*）" };
  }
  if (
    /\.acceptance\.test\.[^/]+$/u.test(baseName) ||
    /(?:^|\/)acceptance\/.+\.test\.[^/]+$/u.test(filePath)
  ) {
    return { kind: "full", category: "验收预写的测试" };
  }
  return { kind: "none" };
}

function parsePackageJsonObject(
  rawContent: string | null,
):
  | { readonly ok: true; readonly obj: Record<string, unknown> | null }
  | { readonly ok: false; readonly reason: string } {
  if (rawContent === null) {
    return { ok: true, obj: null };
  }
  try {
    return { ok: true, obj: parseJson(rawContent, PackageJsonObjectSchema) };
  } catch (err: unknown) {
    return { ok: false, reason: `不是合法 JSON 对象（${formatUnknownError(err)}）` };
  }
}

function extractScriptsMap(
  obj: Record<string, unknown> | null,
):
  | { readonly ok: true; readonly scripts: Readonly<Record<string, string>> }
  | { readonly ok: false; readonly reason: string } {
  if (obj === null || obj["scripts"] === undefined) {
    return { ok: true, scripts: {} };
  }
  const parsed = StringRecordSchema.safeParse(obj["scripts"]);
  if (!parsed.success) {
    return { ok: false, reason: '"scripts" 字段不是字符串映射对象' };
  }
  return { ok: true, scripts: parsed.data };
}

function diffScriptKeys(
  baseScripts: Readonly<Record<string, string>>,
  headScripts: Readonly<Record<string, string>>,
): readonly string[] {
  const allKeys = [
    ...new Set([...Object.keys(baseScripts), ...Object.keys(headScripts)]),
  ].sort(compareCodeUnitOrder);
  return allKeys.filter((key) => baseScripts[key] !== headScripts[key]);
}

function findForbiddenLocalDependencies(
  obj: Record<string, unknown> | null,
): readonly string[] {
  if (obj === null) return [];
  const bad: string[] = [];
  for (const section of DEPENDENCY_SECTIONS) {
    const rawSection = obj[section];
    if (rawSection === undefined) continue;
    const parsed = StringRecordSchema.safeParse(rawSection);
    if (!parsed.success) {
      bad.push(`${section} 不是合法字符串映射对象`);
      continue;
    }
    for (const [depName, spec] of Object.entries(parsed.data)) {
      if (FORBIDDEN_LOCAL_DEP_RE.test(spec.trim())) {
        bad.push(`${section}.${depName}="${spec}"`);
      }
    }
  }
  return bad;
}

function hasPnpmFieldChanged(
  baseObj: Record<string, unknown> | null,
  headObj: Record<string, unknown> | null,
): boolean {
  const baseJson = JSON.stringify(baseObj?.["pnpm"] ?? null);
  const headJson = JSON.stringify(headObj?.["pnpm"] ?? null);
  return baseJson !== headJson;
}

/**
 * 校验子包 package.json：禁止修改 scripts、pnpm 字段，禁止依赖中使用 file:/link: 本地路径逃逸；
 * 正常修改 dependencies / devDependencies（如 "catalog:"、"workspace:*"）、bin、exports 放行。
 */
export function checkPackageJsonScriptsChange(
  diff: PackageJsonDiffInput,
): ProtectedPathViolation | null {
  const baseObjRes = parsePackageJsonObject(diff.baseContent);
  const headObjRes = parsePackageJsonObject(diff.headContent);
  if (!headObjRes.ok) {
    return {
      code: "protected_package_scripts_modified",
      path: diff.path,
      message: `${diff.path} 解析失败（${headObjRes.reason}），无法确认未改动受保护字段；请修正 JSON 格式后重试。`,
    };
  }
  if (!baseObjRes.ok) {
    return {
      code: "protected_package_scripts_modified",
      path: diff.path,
      message: `基准版本的 ${diff.path} 无法解析（${baseObjRes.reason}），无法安全放行；请另开带 "${CHECK_ADJUSTMENT_LABEL}" 标签的检查调整单处理。`,
    };
  }

  const baseScripts = extractScriptsMap(baseObjRes.obj);
  const headScripts = extractScriptsMap(headObjRes.obj);
  if (!headScripts.ok) {
    return {
      code: "protected_package_scripts_modified",
      path: diff.path,
      message: `${diff.path} 的 ${headScripts.reason}；请修正后重试。`,
    };
  }
  if (!baseScripts.ok) {
    return {
      code: "protected_package_scripts_modified",
      path: diff.path,
      message: `基准版本 ${diff.path} 的 ${baseScripts.reason}；请另开检查调整单处理。`,
    };
  }

  const changedKeys = diffScriptKeys(baseScripts.scripts, headScripts.scripts);
  const localDeps = findForbiddenLocalDependencies(headObjRes.obj);
  const pnpmChanged = hasPnpmFieldChanged(baseObjRes.obj, headObjRes.obj);
  if (changedKeys.length === 0 && localDeps.length === 0 && !pnpmChanged) {
    return null;
  }

  const reasons: string[] = [];
  if (changedKeys.length > 0) {
    reasons.push(`改动受保护的 scripts（${changedKeys.join("、")}）`);
  }
  if (localDeps.length > 0) {
    reasons.push(`依赖禁止使用 file:/link: 本地路径（${localDeps.join("、")}）`);
  }
  if (pnpmChanged) {
    reasons.push("禁止改动 pnpm 字段（overrides / onlyBuiltDependencies 等）");
  }
  return {
    code: "protected_package_scripts_modified",
    path: diff.path,
    message: `普通 PR 对 ${diff.path} 的改动违规：${reasons.join("；")}。正常修改 dependencies / devDependencies（使用 "catalog:" 或 "workspace:*"）不受影响；若确需调整受保护字段，请另开带 "${CHECK_ADJUSTMENT_LABEL}"（「检查调整」）标签的单独工单（见 ADR 0012）。`,
  };
}
