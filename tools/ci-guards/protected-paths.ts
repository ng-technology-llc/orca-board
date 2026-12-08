import { RELEASE_PUBLIC_KEY_REPO_PATH } from "@orca-board/contract";
import {
  CHECK_ADJUSTMENT_LABEL,
  classifyProtectedPath as classifyProtectedPathCore,
  inspectWorkspacePackageJsonChange,
  type PackageJsonDiffInput,
  type ProtectedPathCategory,
} from "@orca-board/leak-scan";

export { CHECK_ADJUSTMENT_LABEL, type PackageJsonDiffInput };

export type ProtectedPathClassification =
  | { readonly kind: "none" }
  | { readonly kind: "full"; readonly category: string }
  | { readonly kind: "package-json-scripts" }
  | { readonly kind: "pnpm-workspace" };

export interface ProtectedPathViolation {
  readonly code: "protected_file_modified" | "protected_package_scripts_modified";
  readonly path: string;
  readonly message: string;
}

const CATEGORY_ZH_LABELS: Readonly<Record<ProtectedPathCategory, string>> = {
  release_public_key: `发版验签公钥（${RELEASE_PUBLIC_KEY_REPO_PATH}）`,
  root_package_json: "根 package.json（全仓工具依赖、脚本、engines 与 pnpm 配置）",
  leak_scan_package: "防泄露扫描核心包（packages/leak-scan/）",
  outbound_args_package: "外发命令参数解析与判定核心包（packages/outbound-args/）",
  unmanaged_package_json: "非受管路径的 package.json",
  ignore_or_attributes: "Git 与检查忽略/属性配置（.gitignore / .gitattributes）",
  github_config: "CI 工作流与 GitHub 配置（.github/）",
  git_hooks: "Git 钩子（.githooks/）",
  repo_tools: "仓库检查脚本与工具（tools/）",
  eslint_config: "ESLint 配置",
  tsconfig: "TypeScript 编译配置（tsconfig*.json）",
  vitest_config: "Vitest 测试配置",
  npmrc: "依赖与供应链配置（.npmrc）",
  dependency_cruiser_config: "模块边界检查配置（.dependency-cruiser.*）",
  gitleaks_config: "防泄露检查配置（.gitleaks*）",
  acceptance_test: "验收预写的测试",
};

/**
 * 按 ADR 0012「防止把检查改松」对仓库相对路径进行受保护分类（规则单一来源在 @orca-board/leak-scan）。
 */
export function classifyProtectedPath(
  filePath: string,
): ProtectedPathClassification {
  const result = classifyProtectedPathCore(filePath);
  if (result.kind === "full") {
    return { kind: "full", category: CATEGORY_ZH_LABELS[result.category] };
  }
  return result;
}

/**
 * 校验子包 package.json：
 * 禁止修改 scripts、pnpm/overrides/resolutions/bundledDependencies 字段；
 * 依赖字段严格白名单，仅允许 "catalog:"（先在 pnpm-workspace.yaml 登记精确版本）或 "workspace:*"。
 */
export function checkPackageJsonScriptsChange(
  diff: PackageJsonDiffInput,
): ProtectedPathViolation | null {
  const inspection = inspectWorkspacePackageJsonChange(diff);
  if (inspection.ok) return null;

  switch (inspection.reason) {
    case "head_invalid_json":
      return {
        code: "protected_package_scripts_modified",
        path: diff.path,
        message: `${diff.path} 解析失败（不是合法 JSON 对象（${inspection.detail ?? ""}）），无法确认未改动受保护字段；请修正 JSON 格式后重试。`,
      };
    case "base_invalid_json":
      return {
        code: "protected_package_scripts_modified",
        path: diff.path,
        message: `基准版本的 ${diff.path} 无法解析（不是合法 JSON 对象（${inspection.detail ?? ""}）），无法安全放行；请另开带 "${CHECK_ADJUSTMENT_LABEL}" 标签的检查调整单处理。`,
      };
    case "head_invalid_scripts":
      return {
        code: "protected_package_scripts_modified",
        path: diff.path,
        message: `${diff.path} 的 "scripts" 字段不是字符串映射对象；请修正后重试。`,
      };
    case "base_invalid_scripts":
      return {
        code: "protected_package_scripts_modified",
        path: diff.path,
        message: `基准版本 ${diff.path} 的 "scripts" 字段不是字符串映射对象；请另开检查调整单处理。`,
      };
    case "policy_violation": {
      const reasons: string[] = [];
      const changedKeys = inspection.changedScripts ?? [];
      const badDeps = inspection.disallowedDependencies ?? [];
      const changedExtra = inspection.changedExtraFields ?? [];
      if (changedKeys.length > 0) {
        reasons.push(`改动受保护的 scripts（${changedKeys.join("、")}）`);
      }
      if (badDeps.length > 0) {
        reasons.push(
          `子包依赖只允许写 "catalog:" 或 "workspace:*"，禁止直接写版本号、相对路径、本地协议或外部地址（违规项：${badDeps.join("、")}）`,
        );
      }
      if (changedExtra.length > 0) {
        reasons.push(`禁止改动受保护字段（${changedExtra.join("、")}）`);
      }
      return {
        code: "protected_package_scripts_modified",
        path: diff.path,
        message: `普通 PR 对 ${diff.path} 的改动违规：${reasons.join("；")}。请先在 pnpm-workspace.yaml 的 catalog 登记精确 SemVer 版本，再在子包中写 "catalog:"（仓内子包写 "workspace:*"）；若确需调整受保护字段，请另开带 "${CHECK_ADJUSTMENT_LABEL}"（「检查调整」）标签的单独工单（见 ADR 0012）。`,
      };
    }
  }
}
