import {
  checkFileName,
  isTestFilePath,
  parseFileKind,
  type LayoutRuleViolation,
} from "./naming-rules.ts";
import { isSingleFeaturePackage } from "./vocabulary.ts";

export interface DirTreeIndex {
  readonly codeRoot: string;
  readonly filesByDir: ReadonlyMap<string, readonly string[]>;
  readonly subdirsByDir: ReadonlyMap<string, ReadonlySet<string>>;
  readonly allDirs: readonly string[];
}

function getBlockTestingDir(block: string): string {
  return block === "tools" ? "tools/testing" : `${block}/src/testing`;
}

export function isInsideTestOnlyDir(filePath: string): boolean {
  return /(?:^|\/)testing\//u.test(filePath) || filePath.includes("/hub/sim/");
}

export function isTestForbiddenRootDir(block: string, dirPath: string): boolean {
  if (block === "tools") return dirPath === "tools";
  if (isSingleFeaturePackage(block)) return false;
  if (dirPath === `${block}/src`) return true;
  if (block === "apps/server") {
    return (
      dirPath === "apps/server/src/api" ||
      dirPath === "apps/server/src/service" ||
      dirPath === "apps/server/src/adapters"
    );
  }
  return false;
}

function collectSiblingCodeStems(directFiles: readonly string[]): ReadonlySet<string> {
  const stems = new Set<string>();
  for (const filePath of directFiles) {
    if (isTestFilePath(filePath)) continue;
    const fileName = filePath.slice(filePath.lastIndexOf("/") + 1);
    if (fileName.endsWith(".tsx")) {
      stems.add(fileName.slice(0, -4));
    } else if (fileName.endsWith(".ts")) {
      stems.add(fileName.slice(0, -3));
    }
  }
  return stems;
}

function hasMatchingSiblingStem(
  beforeTestTail: string,
  siblingStems: ReadonlySet<string>,
): boolean {
  const parts = beforeTestTail.split(".");
  let prefix = "";
  for (const part of parts) {
    prefix = prefix.length === 0 ? part : `${prefix}.${part}`;
    if (siblingStems.has(prefix)) return true;
  }
  return false;
}

function getFeatureFolderNameForTest(block: string, dirPath: string): string {
  if (isSingleFeaturePackage(block) && dirPath === `${block}/src`) {
    return block.slice(block.lastIndexOf("/") + 1);
  }
  return dirPath.slice(dirPath.lastIndexOf("/") + 1);
}

function checkSingleTestPlacement(
  block: string,
  codeRoot: string,
  testingDir: string,
  dirPath: string,
  filePath: string,
  featureName: string,
  siblingStems: ReadonlySet<string>,
  hasForbiddenTestSuffix: boolean,
): LayoutRuleViolation | null {
  if (isInsideTestOnlyDir(filePath)) return null;
  if (isTestForbiddenRootDir(block, dirPath)) {
    return {
      path: filePath,
      message: `不允许在 "${dirPath}/" 根目录放测试文件；测单个模块请移到对应功能文件夹紧挨被测文件（如 ${codeRoot}/<功能>/<模块>.test.ts），跨功能测试请移到 ${testingDir}/（见 docs/adr/0012-code-standards-layout-docs.md）。`,
    };
  }
  if (hasForbiddenTestSuffix) return null;
  const fileName = filePath.slice(filePath.lastIndexOf("/") + 1);
  const parsed = parseFileKind(fileName);
  if (!parsed.isTest) return null;
  if (
    parsed.subject === featureName ||
    hasMatchingSiblingStem(parsed.beforeTestTail, siblingStems)
  ) {
    return null;
  }
  return {
    path: filePath,
    message: `测试文件 "${filePath}" 旁没有同名被测文件 "${parsed.subject}.ts" / "${parsed.subject}.tsx"，且未按所在功能文件夹名 "${featureName}" 起名；请对应同名被测文件、改名为 "${featureName}.integration.test.ts"（或 "${featureName}.test.ts"），或将跨功能测试移到 ${testingDir}/（见 docs/adr/0012-code-standards-layout-docs.md）。`,
  };
}

export function checkBlockFilesNamingAndTests(
  block: string,
  index: DirTreeIndex,
): LayoutRuleViolation[] {
  const violations: LayoutRuleViolation[] = [];
  const testingDir = getBlockTestingDir(block);

  for (const dirPath of index.allDirs) {
    const directFiles = index.filesByDir.get(dirPath) ?? [];
    const siblingStems = collectSiblingCodeStems(directFiles);
    const featureName = getFeatureFolderNameForTest(block, dirPath);

    for (const filePath of directFiles) {
      const nameOutcome = checkFileName(filePath, block);
      violations.push(...nameOutcome.violations);
      if (!isTestFilePath(filePath)) continue;
      const placementIssue = checkSingleTestPlacement(
        block,
        index.codeRoot,
        testingDir,
        dirPath,
        filePath,
        featureName,
        siblingStems,
        nameOutcome.hasForbiddenTestSuffix,
      );
      if (placementIssue !== null) violations.push(placementIssue);
    }
  }
  return violations;
}
