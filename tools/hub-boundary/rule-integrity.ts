import { lstat } from "node:fs/promises";
import { join } from "node:path";
import type { IForbiddenRuleType } from "dependency-cruiser";
import { formatUnknownError } from "../quality/check-shared.ts";
import { ALL_MANIFEST_FILES, HUB_BOUNDARY_DIRECTORIES } from "./manifest.ts";

export interface BoundaryViolation {
  readonly scope: string;
  readonly message: string;
}

function normalizePatternList(raw: string | readonly string[] | undefined): readonly string[] {
  if (raw === undefined) return [];
  return typeof raw === "string" ? [raw] : raw;
}

function checkAnchoredField(
  ruleName: string,
  fieldLabel: string,
  raw: string | readonly string[] | undefined,
  violations: BoundaryViolation[],
): void {
  for (const pattern of normalizePatternList(raw)) {
    if (!pattern.startsWith("^")) {
      violations.push({
        scope: `depcruise:${ruleName}.${fieldLabel}`,
        message: `依赖图规则 "${ruleName}" 的 ${fieldLabel} 模式 "${pattern}" 未以 "^" 从仓库根锚定（ADR 0022 禁止后缀匹配）。请改为以 "^" 开头的根锚定正则。`,
      });
    }
  }
}

/**
 * Verifies every hub-boundary dependency-cruiser rule anchors all path/pathNot
 * matchers from the repository root (`^`) rather than suffix matching.
 */
export function checkDepcruiseRuleAnchors(
  rules: readonly IForbiddenRuleType[],
): readonly BoundaryViolation[] {
  const violations: BoundaryViolation[] = [];
  for (const rule of rules) {
    const ruleName = rule.name ?? "<unnamed>";
    if (!ruleName.startsWith("hub-boundary-")) {
      violations.push({
        scope: `depcruise:${ruleName}`,
        message: `能力边界规则名 "${ruleName}" 必须以 "hub-boundary-" 开头，便于统一盘点与测试。`,
      });
    }
    checkAnchoredField(ruleName, "from.path", rule.from.path, violations);
    checkAnchoredField(ruleName, "from.pathNot", rule.from.pathNot, violations);
    if ("to" in rule) {
      checkAnchoredField(ruleName, "to.path", rule.to.path, violations);
      checkAnchoredField(ruleName, "to.pathNot", rule.to.pathNot, violations);
    }
  }
  return violations;
}

/**
 * Verifies every file and directory named in hub-boundary rules actually exists
 * in the repository so renames/moves fail immediately instead of silently weakening rules.
 */
export async function checkManifestPathsExist(
  repoRoot: string,
  files: readonly string[] = ALL_MANIFEST_FILES,
  directories: readonly string[] = HUB_BOUNDARY_DIRECTORIES,
): Promise<readonly BoundaryViolation[]> {
  const violations: BoundaryViolation[] = [];
  for (const relFile of files) {
    try {
      const st = await lstat(join(repoRoot, relFile));
      if (!st.isFile()) {
        violations.push({
          scope: `exists:${relFile}`,
          message: `能力边界规则点名的文件 "${relFile}" 不是普通文件；若已改名或搬家，请同步更新 tools/hub-boundary/manifest.ts 与依赖图规则（ADR 0022）。`,
        });
      }
    } catch (err: unknown) {
      violations.push({
        scope: `exists:${relFile}`,
        message: `能力边界规则点名的文件 "${relFile}" 在仓库中不存在（${formatUnknownError(err)}）；若已改名或搬家，请同步更新 tools/hub-boundary/manifest.ts 与依赖图规则（ADR 0022）。`,
      });
    }
  }
  for (const relDir of directories) {
    try {
      const st = await lstat(join(repoRoot, relDir));
      if (!st.isDirectory()) {
        violations.push({
          scope: `exists:${relDir}`,
          message: `能力边界规则点名的目录 "${relDir}" 不是目录；请同步更新 tools/hub-boundary/manifest.ts（ADR 0022）。`,
        });
      }
    } catch (err: unknown) {
      violations.push({
        scope: `exists:${relDir}`,
        message: `能力边界规则点名的目录 "${relDir}" 在仓库中不存在（${formatUnknownError(err)}）；请同步更新 tools/hub-boundary/manifest.ts（ADR 0022）。`,
      });
    }
  }
  return violations;
}
