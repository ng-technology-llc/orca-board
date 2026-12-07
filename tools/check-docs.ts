import {
  GitTrackedFilesSchema,
  RepoRelativePathSchema,
  compareCodeUnitOrder,
  listGitWorkspaceFiles,
  readRepoTrackedFileText,
  runCliIfMain,
} from "./check-shared.ts";
import {
  checkBilingualGuides,
  checkReadmePair,
  type DocsCheckSource,
  type DocsViolation,
} from "./docs/bilingual.ts";
import {
  MAX_INSTRUCTION_LINES,
  checkInstructionFileLimit,
  type ExpandedInstructionReport,
} from "./docs/instruction-lines.ts";

export {
  GitTrackedFilesSchema,
  MAX_INSTRUCTION_LINES,
  RepoRelativePathSchema,
  type DocsCheckSource,
  type DocsViolation,
  type ExpandedInstructionReport,
};

export interface DocsCheckResult {
  readonly ok: boolean;
  readonly pairedGuideCount: number;
  readonly instructionReports: readonly ExpandedInstructionReport[];
  readonly violations: readonly DocsViolation[];
}

function collectInstructionTargets(sortedFiles: readonly string[]): readonly string[] {
  const targets: string[] = ["AGENTS.md"];
  if (sortedFiles.includes("CLAUDE.md")) {
    targets.push("CLAUDE.md");
  }
  for (const filePath of sortedFiles) {
    if (
      filePath.startsWith("packages/charters/") &&
      filePath.endsWith(".md") &&
      !filePath.split("/").includes("__tests__") &&
      !/\.(?:test|spec)\.md$/u.test(filePath)
    ) {
      targets.push(filePath);
    }
  }
  return targets;
}

export async function checkDocs(source: DocsCheckSource): Promise<DocsCheckResult> {
  const sortedFiles = [...GitTrackedFilesSchema.parse(await source.listFiles())].sort(
    compareCodeUnitOrder,
  );
  const violations: DocsViolation[] = [];

  await checkReadmePair(source, violations);
  const pairedGuideCount = await checkBilingualGuides(sortedFiles, source, violations);

  const instructionTargets = collectInstructionTargets(sortedFiles);
  const instructionReports: ExpandedInstructionReport[] = [];
  for (const target of instructionTargets) {
    const report = await checkInstructionFileLimit(target, source, violations);
    if (report !== null) {
      instructionReports.push(report);
    }
  }

  violations.sort((a, b) =>
    a.file !== b.file ? compareCodeUnitOrder(a.file, b.file) : a.line - b.line,
  );
  return {
    ok: violations.length === 0,
    pairedGuideCount,
    instructionReports,
    violations,
  };
}

export function createDefaultSource(cwd: string): DocsCheckSource {
  return {
    listFiles: () => listGitWorkspaceFiles(cwd),
    readFileText: (filePath) =>
      readRepoTrackedFileText(cwd, filePath, { fatalUtf8: true }),
  };
}

export function formatViolationReport(violations: readonly DocsViolation[]): string {
  return violations.map((v) => `${v.file}:${String(v.line)}: ${v.message}`).join("\n");
}

async function runCli(): Promise<void> {
  const result = await checkDocs(createDefaultSource(process.cwd()));
  if (!result.ok) {
    process.stderr.write(
      `文档与常读说明检查未通过，共 ${String(result.violations.length)} 处问题：\n${formatViolationReport(result.violations)}\n`,
    );
    process.exitCode = 1;
    return;
  }
  const summary = result.instructionReports
    .map((r) => `${r.file}(${String(r.expandedLines)}/${String(MAX_INSTRUCTION_LINES)}行)`)
    .join("、");
  process.stdout.write(
    `文档与常读说明检查通过：已核对 README 双语互链、${String(result.pairedGuideCount)} 组 docs/guide/ 指南对齐，常读说明：${summary}。\n`,
  );
}

runCliIfMain(import.meta.url, "文档与常读说明检查", runCli);
