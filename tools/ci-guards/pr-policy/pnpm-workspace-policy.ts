import { compareCodeUnitOrder } from "../../quality/check-shared.ts";
import { parseWorkspaceYaml } from "./pnpm-workspace-parser.ts";
import { CHECK_ADJUSTMENT_LABEL, type ProtectedPathViolation } from "./protected-paths.ts";

const VALID_NPM_PACKAGE_NAME_RE =
  /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/u;
const EXACT_SEMVER_RE =
  /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/u;

function isValidNewCatalogEntry(pkgName: string, version: string): boolean {
  return VALID_NPM_PACKAGE_NAME_RE.test(pkgName) && EXACT_SEMVER_RE.test(version);
}

function findNonCatalogDiffKeys(
  baseMap: ReadonlyMap<string, readonly string[]>,
  headMap: ReadonlyMap<string, readonly string[]>,
): readonly string[] {
  const allKeys = [...new Set([...baseMap.keys(), ...headMap.keys()])].sort(compareCodeUnitOrder);
  return allKeys.filter((key) => {
    const a = baseMap.get(key);
    const b = headMap.get(key);
    if (a === undefined || b === undefined || a.length !== b.length) return true;
    return a.some((line, i) => line !== b[i]);
  });
}

function findCatalogViolations(
  baseCatalog: ReadonlyMap<string, string>,
  headCatalog: ReadonlyMap<string, string>,
): readonly string[] {
  const problems: string[] = [];
  for (const [pkg, baseVer] of [...baseCatalog.entries()].sort(([a], [b]) => compareCodeUnitOrder(a, b))) {
    const headVer = headCatalog.get(pkg);
    if (headVer === undefined) {
      problems.push(`删除已有 catalog 条目 "${pkg}"（原版本 ${baseVer}）`);
    } else if (headVer !== baseVer) {
      problems.push(`修改已有 catalog 条目 "${pkg}"（${baseVer} -> ${headVer}）`);
    }
  }
  for (const [pkg, headVer] of [...headCatalog.entries()].sort(([a], [b]) => compareCodeUnitOrder(a, b))) {
    if (baseCatalog.has(pkg)) continue;
    if (!isValidNewCatalogEntry(pkg, headVer)) {
      problems.push(
        `新增非法 catalog 条目 "${pkg}": "${headVer}"（仅允许合法包名与精确 SemVer 版本号，禁止 npm:/file:/link:/git:/URL/范围符）`,
      );
    }
  }
  return problems;
}

/**
 * 按字段校验 pnpm-workspace.yaml：
 * 锁死非 catalog 顶层字段和已有 catalog 条目，仅允许在 catalog 新增精确 SemVer 版本条目。
 */
export function checkPnpmWorkspaceYamlChange(params: {
  readonly baseContent: string | null;
  readonly headContent: string | null;
}): ProtectedPathViolation | null {
  const filePath = "pnpm-workspace.yaml";
  if (params.baseContent === null || params.headContent === null) {
    return {
      code: "protected_file_modified",
      path: filePath,
      message: `普通 PR 不允许新增或删除 ${filePath}；若确需调整，请另开带 "${CHECK_ADJUSTMENT_LABEL}" 标签的单独工单。`,
    };
  }
  const baseParsed = parseWorkspaceYaml(params.baseContent);
  if (!baseParsed.ok) {
    return {
      code: "protected_file_modified",
      path: filePath,
      message: `基准版本 ${filePath} 解析失败（${baseParsed.reason}）；请另开带 "${CHECK_ADJUSTMENT_LABEL}" 标签的检查调整单处理。`,
    };
  }
  const headParsed = parseWorkspaceYaml(params.headContent);
  if (!headParsed.ok) {
    return {
      code: "protected_file_modified",
      path: filePath,
      message: `${filePath} 解析失败（${headParsed.reason}）；普通 PR 只能在 catalog 中新增精确版本条目。`,
    };
  }

  const changedTopKeys = findNonCatalogDiffKeys(baseParsed.data.nonCatalog, headParsed.data.nonCatalog);
  const catalogProblems = findCatalogViolations(baseParsed.data.catalog, headParsed.data.catalog);
  if (changedTopKeys.length === 0 && catalogProblems.length === 0) {
    return null;
  }

  const parts: string[] = [];
  if (changedTopKeys.length > 0) {
    parts.push(`禁止改动除 catalog 外的顶层配置：${changedTopKeys.join("、")}`);
  }
  if (catalogProblems.length > 0) {
    parts.push(catalogProblems.join("；"));
  }
  return {
    code: "protected_file_modified",
    path: filePath,
    message: `普通 PR 对 ${filePath} 的改动违规（${parts.join("；")}）。普通 PR 仅允许在 catalog 中新增精确 SemVer 版本条目；如需调整其他配置或修改已有依赖版本，请另开带 "${CHECK_ADJUSTMENT_LABEL}"（「检查调整」）标签的单独工单（见 ADR 0012）。`,
  };
}

/**
 * 为 sync-base-config 合并 pnpm-workspace.yaml：
 * 以主干非 catalog 配置和主干已有 catalog 条目为准，仅合并保留工作目录中合法新增的精确版本 catalog 条目。
 */
export function mergeBasePnpmWorkspaceWithPrCatalog(params: {
  readonly baseContent: string;
  readonly workingContent: string | null;
}): string {
  if (params.workingContent === null) return params.baseContent;
  const baseParsed = parseWorkspaceYaml(params.baseContent);
  const workingParsed = parseWorkspaceYaml(params.workingContent);
  if (!baseParsed.ok || !workingParsed.ok || baseParsed.data.catalogBlockStart === -1) {
    return params.baseContent;
  }

  const mergedCatalog = new Map<string, string>(baseParsed.data.catalog);
  let addedCount = 0;
  for (const [pkg, ver] of workingParsed.data.catalog.entries()) {
    if (!mergedCatalog.has(pkg) && isValidNewCatalogEntry(pkg, ver)) {
      mergedCatalog.set(pkg, ver);
      addedCount += 1;
    }
  }
  if (addedCount === 0) return params.baseContent;

  const lines = params.baseContent.split(/\r?\n/u);
  const sortedEntries = [...mergedCatalog.entries()]
    .sort(([a], [b]) => compareCodeUnitOrder(a, b))
    .map(([pkg, ver]) => `${baseParsed.data.catalogIndent}"${pkg}": "${ver}"`);
  return [
    ...lines.slice(0, baseParsed.data.catalogBlockStart + 1),
    ...sortedEntries,
    ...lines.slice(baseParsed.data.catalogBlockEnd),
  ].join("\n");
}
