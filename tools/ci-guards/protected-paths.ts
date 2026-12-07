import { parseJson } from "@orca-board/contract";
import { z } from "zod";
import { compareCodeUnitOrder, formatUnknownError } from "../check-shared.ts";

export const CHECK_ADJUSTMENT_LABEL = "check-adjustment";

export type ProtectedPathClassification =
  | { readonly kind: "none" }
  | { readonly kind: "full"; readonly category: string }
  | { readonly kind: "package-json-scripts" };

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

const PackageJsonObjectSchema = z.record(z.string(), z.unknown());
const ScriptsRecordSchema = z.record(z.string(), z.string());

function getBasename(filePath: string): string {
  const slashIdx = filePath.lastIndexOf("/");
  return slashIdx === -1 ? filePath : filePath.slice(slashIdx + 1);
}

/**
 * 按 ADR 0012「防止把检查改松」对仓库相对路径进行受保护分类。
 */
export function classifyProtectedPath(
  filePath: string,
): ProtectedPathClassification {
  const baseName = getBasename(filePath);
  if (baseName === "package.json") {
    return { kind: "package-json-scripts" };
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
  if (filePath === "pnpm-workspace.yaml" || baseName === ".npmrc") {
    return { kind: "full", category: "依赖与供应链配置（pnpm-workspace.yaml）" };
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

function parsePackageScripts(
  rawContent: string | null,
):
  | { readonly ok: true; readonly scripts: Readonly<Record<string, string>> }
  | { readonly ok: false; readonly reason: string } {
  if (rawContent === null) {
    return { ok: true, scripts: {} };
  }
  let parsedObj: Record<string, unknown>;
  try {
    parsedObj = parseJson(rawContent, PackageJsonObjectSchema);
  } catch (err: unknown) {
    return { ok: false, reason: `不是合法 JSON 对象（${formatUnknownError(err)}）` };
  }
  const rawScripts = parsedObj["scripts"];
  if (rawScripts === undefined) {
    return { ok: true, scripts: {} };
  }
  const parsedScripts = ScriptsRecordSchema.safeParse(rawScripts);
  if (!parsedScripts.success) {
    return { ok: false, reason: '"scripts" 字段不是字符串映射对象' };
  }
  return { ok: true, scripts: parsedScripts.data };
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

/**
 * 仅比对 package.json 中的 scripts 字段；修改 dependencies 等其他字段不拦截。
 */
export function checkPackageJsonScriptsChange(
  diff: PackageJsonDiffInput,
): ProtectedPathViolation | null {
  const baseParsed = parsePackageScripts(diff.baseContent);
  const headParsed = parsePackageScripts(diff.headContent);

  if (!headParsed.ok) {
    return {
      code: "protected_package_scripts_modified",
      path: diff.path,
      message: `${diff.path} 解析失败（${headParsed.reason}），无法确认未改动受保护的 scripts 字段；请修正 JSON 格式后重试。`,
    };
  }
  if (!baseParsed.ok) {
    return {
      code: "protected_package_scripts_modified",
      path: diff.path,
      message: `基准版本的 ${diff.path} 无法解析（${baseParsed.reason}），无法安全放行；请另开带 "${CHECK_ADJUSTMENT_LABEL}" 标签的检查调整单处理。`,
    };
  }

  const changedKeys = diffScriptKeys(baseParsed.scripts, headParsed.scripts);
  if (changedKeys.length === 0) {
    return null;
  }
  return {
    code: "protected_package_scripts_modified",
    path: diff.path,
    message: `普通 PR 不允许修改 ${diff.path} 的 scripts 字段（变动脚本：${changedKeys.join("、")}）。只改依赖（dependencies / devDependencies）不受影响；若确需调整检查或构建脚本，请另开带 "${CHECK_ADJUSTMENT_LABEL}"（「检查调整」）标签的单独工单（见 ADR 0012）。`,
  };
}
