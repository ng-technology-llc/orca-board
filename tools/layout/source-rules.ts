import { posix } from "node:path";
import ts from "typescript";
import { compareCodeUnitOrder } from "../quality/check-shared.ts";
import { isTestFilePath, type LayoutRuleViolation } from "./naming-rules.ts";
import { getBlockCodeRoot } from "./structure-rules.ts";
import { isInsideTestOnlyDir } from "./test-placement-rules.ts";
import { ADR0022_NAMED_INDEX_FILES } from "./vocabulary.ts";

const CODE_EXT_RE = /\.tsx?$/u;
const AUX_TEST_FILE_RE = /(?:\.(?:integration|e2e)-helper|-test-fixture)\.tsx?$/u;

function isNonProdOrTestFile(filePath: string): boolean {
  return (
    isTestFilePath(filePath) ||
    isInsideTestOnlyDir(filePath) ||
    AUX_TEST_FILE_RE.test(filePath)
  );
}

function isSharedDirFile(block: string, filePath: string): boolean {
  if (block === "tools") return filePath.startsWith("tools/shared/");
  if (filePath.startsWith(`${block}/src/shared/`)) return true;
  if (block === "apps/server") {
    return /^apps\/server\/src\/(?:api|service|adapters)\/shared\//u.test(filePath);
  }
  return false;
}

function getFeatureConsumerKey(block: string, filePath: string): string | null {
  if (isSharedDirFile(block, filePath) || isNonProdOrTestFile(filePath)) return null;
  const rootPrefix = `${getBlockCodeRoot(block)}/`;
  if (!filePath.startsWith(rootPrefix)) return null;
  const segments = filePath.slice(rootPrefix.length).split("/");
  if (block === "apps/server") {
    if (segments.length < 3) return null;
    const [layer, feature] = segments;
    if (layer === undefined || feature === undefined) return null;
    return layer === "adapters" ? `adapters/${feature}` : feature;
  }
  return segments.length >= 2 ? (segments[0] ?? null) : null;
}

function getFeatureMoveTarget(block: string, consumerKey: string, fileName: string): string {
  if (block === "tools") return `tools/${consumerKey}/${fileName}`;
  if (block === "apps/server") {
    return consumerKey.startsWith("adapters/")
      ? `apps/server/src/${consumerKey}/${fileName}`
      : `apps/server/src/service/${consumerKey}/${fileName}`;
  }
  return `${block}/src/${consumerKey}/${fileName}`;
}

function analyzeReExportOnlyIndex(sourceFile: ts.SourceFile): {
  readonly isBarrel: boolean;
  readonly targets: readonly string[];
} {
  const targets = new Set<string>();
  for (const stmt of sourceFile.statements) {
    if (ts.isExportDeclaration(stmt)) {
      if (stmt.moduleSpecifier !== undefined && ts.isStringLiteral(stmt.moduleSpecifier)) {
        targets.add(stmt.moduleSpecifier.text);
      }
      continue;
    }
    if (ts.isImportDeclaration(stmt)) {
      if (ts.isStringLiteral(stmt.moduleSpecifier)) targets.add(stmt.moduleSpecifier.text);
      continue;
    }
    return { isBarrel: false, targets: [] };
  }
  return { isBarrel: true, targets: [...targets].sort(compareCodeUnitOrder) };
}

async function checkFeatureBarrelIndexes(
  block: string,
  blockFiles: readonly string[],
  readTrackedFileText: (filePath: string) => Promise<string | null>,
  violations: LayoutRuleViolation[],
): Promise<void> {
  const codePrefix = `${getBlockCodeRoot(block)}/`;
  for (const filePath of blockFiles) {
    if (!filePath.startsWith(codePrefix)) continue;
    const fileName = filePath.slice(filePath.lastIndexOf("/") + 1);
    if (fileName !== "index.ts" && fileName !== "index.tsx") continue;
    if (filePath === `${block}/src/index.ts` || ADR0022_NAMED_INDEX_FILES.has(filePath)) continue;
    const text = await readTrackedFileText(filePath);
    if (text === null) continue;
    const sf = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, false);
    const analysis = analyzeReExportOnlyIndex(sf);
    if (!analysis.isBarrel) continue;
    const targetHint =
      analysis.targets.length > 0
        ? `直接从 ${analysis.targets.join("、")}（或包根入口 ${block}/src/index.ts）导入`
        : `让调用方直接从具体模块（或包根入口 ${block}/src/index.ts）导入`;
    violations.push({
      path: filePath,
      message: `功能文件夹内禁止建只转手的 index.ts（包根入口与 ADR 0022 点名入口除外）；请删除 "${filePath}"，改为${targetHint}（见 docs/adr/0012-code-standards-layout-docs.md）。`,
    });
  }
}

function extractRelativeSpecifiers(sourceFile: ts.SourceFile): readonly string[] {
  const specs: string[] = [];
  const visit = (node: ts.Node): void => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier !== undefined &&
      ts.isStringLiteral(node.moduleSpecifier) &&
      node.moduleSpecifier.text.startsWith(".")
    ) {
      specs.push(node.moduleSpecifier.text);
    } else if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments.length === 1
    ) {
      const arg = node.arguments[0];
      if (arg !== undefined && ts.isStringLiteral(arg) && arg.text.startsWith(".")) {
        specs.push(arg.text);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sourceFile);
  return specs;
}

function resolveRelativeTarget(
  fromFile: string,
  specifier: string,
  trackedCodeSet: ReadonlySet<string>,
): string | null {
  const base = posix.normalize(posix.join(posix.dirname(fromFile), specifier));
  const candidates: string[] = [base];
  if (base.endsWith(".js")) {
    candidates.push(`${base.slice(0, -3)}.ts`, `${base.slice(0, -3)}.tsx`);
  } else if (base.endsWith(".jsx")) {
    candidates.push(`${base.slice(0, -4)}.tsx`, `${base.slice(0, -4)}.ts`);
  } else if (!CODE_EXT_RE.test(base)) {
    candidates.push(`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, `${base}/index.tsx`);
  }
  return candidates.find((candidate) => trackedCodeSet.has(candidate)) ?? null;
}

function enqueueUnvisited(
  parents: ReadonlySet<string> | undefined,
  visited: Set<string>,
  queue: string[],
): void {
  if (parents === undefined) return;
  for (const parent of parents) {
    if (!visited.has(parent)) {
      visited.add(parent);
      queue.push(parent);
    }
  }
}

function collectTransitiveConsumers(
  sharedFile: string,
  directConsumers: ReadonlyMap<string, ReadonlySet<string>>,
  sharedReverseEdges: ReadonlyMap<string, ReadonlySet<string>>,
): ReadonlySet<string> {
  const consumers = new Set<string>();
  const visited = new Set<string>([sharedFile]);
  const queue: string[] = [sharedFile];

  while (queue.length > 0) {
    const current = queue.shift();
    if (current === undefined) continue;
    for (const feature of directConsumers.get(current) ?? []) {
      consumers.add(feature);
    }
    enqueueUnvisited(sharedReverseEdges.get(current), visited, queue);
  }
  return consumers;
}

function addToMapSet(map: Map<string, Set<string>>, key: string, value: string): void {
  let set = map.get(key);
  if (set === undefined) {
    set = new Set<string>();
    map.set(key, set);
  }
  set.add(value);
}

interface SharedDependencyGraph {
  readonly directConsumers: Map<string, Set<string>>;
  readonly sharedReverseEdges: Map<string, Set<string>>;
}

function recordFileSharedEdges(
  filePath: string,
  text: string,
  consumerKey: string | null,
  importerIsShared: boolean,
  trackedCodeSet: ReadonlySet<string>,
  sharedSet: ReadonlySet<string>,
  graph: SharedDependencyGraph,
): void {
  const sf = ts.createSourceFile(filePath, text, ts.ScriptTarget.Latest, false);
  for (const spec of extractRelativeSpecifiers(sf)) {
    const target = resolveRelativeTarget(filePath, spec, trackedCodeSet);
    if (target === null || !sharedSet.has(target) || target === filePath) continue;
    if (importerIsShared) {
      addToMapSet(graph.sharedReverseEdges, target, filePath);
    } else if (consumerKey !== null) {
      addToMapSet(graph.directConsumers, target, consumerKey);
    }
  }
}

async function buildSharedDependencyGraph(
  block: string,
  codeFiles: readonly string[],
  sharedSet: ReadonlySet<string>,
  readTrackedFileText: (filePath: string) => Promise<string | null>,
): Promise<SharedDependencyGraph> {
  const trackedCodeSet = new Set(codeFiles);
  const graph: SharedDependencyGraph = {
    directConsumers: new Map<string, Set<string>>(),
    sharedReverseEdges: new Map<string, Set<string>>(),
  };
  for (const filePath of codeFiles) {
    const consumerKey = getFeatureConsumerKey(block, filePath);
    const importerIsShared = sharedSet.has(filePath);
    if (consumerKey === null && !importerIsShared) continue;
    const text = await readTrackedFileText(filePath);
    if (text === null) continue;
    recordFileSharedEdges(filePath, text, consumerKey, importerIsShared, trackedCodeSet, sharedSet, graph);
  }
  return graph;
}

async function checkSharedMinConsumers(
  block: string,
  blockFiles: readonly string[],
  readTrackedFileText: (filePath: string) => Promise<string | null>,
  violations: LayoutRuleViolation[],
): Promise<void> {
  const codeFiles = blockFiles.filter(
    (filePath) => CODE_EXT_RE.test(filePath) && !isNonProdOrTestFile(filePath),
  );
  const sharedFiles = codeFiles.filter((filePath) => isSharedDirFile(block, filePath));
  if (sharedFiles.length === 0) return;

  const { directConsumers, sharedReverseEdges } = await buildSharedDependencyGraph(
    block,
    codeFiles,
    new Set(sharedFiles),
    readTrackedFileText,
  );

  for (const sharedFile of sharedFiles) {
    const consumers = collectTransitiveConsumers(sharedFile, directConsumers, sharedReverseEdges);
    if (consumers.size >= 2) continue;
    const fileName = sharedFile.slice(sharedFile.lastIndexOf("/") + 1);
    if (consumers.size === 1) {
      const onlyFeature = [...consumers][0] ?? "<功能>";
      const destination = getFeatureMoveTarget(block, onlyFeature, fileName);
      violations.push({
        path: sharedFile,
        message: `shared/ 里的文件至少要被两个不同的功能文件夹引用（测试与 testing/ 不算），"${sharedFile}" 目前只被功能 "${onlyFeature}" 引用；请移到 "${destination}" 并更新引用（见 docs/adr/0012-code-standards-layout-docs.md）。`,
      });
    } else {
      const codeRoot = getBlockCodeRoot(block);
      violations.push({
        path: sharedFile,
        message: `shared/ 里的文件至少要被两个不同的功能文件夹引用（测试与 testing/ 不算），"${sharedFile}" 目前未被任何功能文件夹引用；请移到实际使用它的功能文件夹（如 ${codeRoot}/<功能>/${fileName}）或删除未用文件（见 docs/adr/0012-code-standards-layout-docs.md）。`,
      });
    }
  }
}

export async function checkBlockSourceRules(
  block: string,
  blockFiles: readonly string[],
  readTrackedFileText: (filePath: string) => Promise<string | null>,
): Promise<LayoutRuleViolation[]> {
  const violations: LayoutRuleViolation[] = [];
  await checkFeatureBarrelIndexes(block, blockFiles, readTrackedFileText, violations);
  await checkSharedMinConsumers(block, blockFiles, readTrackedFileText, violations);
  return violations;
}
