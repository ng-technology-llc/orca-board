import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import {
  REQUIRED_SECTION_TITLE,
  validateAdrContent,
  type AdrViolation,
} from "./adr-content.ts";
import {
  compareCodeUnitOrder,
  formatUnknownError,
  isEnoentError,
  runCliIfMain,
} from "../../quality/check-shared.ts";

export { REQUIRED_SECTION_TITLE, validateAdrContent, type AdrViolation };

export const ADR_RELATIVE_DIR = "docs/adr";

export const AdrEntryKindSchema = z.enum([
  "file",
  "directory",
  "symlink",
  "other",
]);

export type AdrEntryKind = z.infer<typeof AdrEntryKindSchema>;

export const AdrDirectoryEntrySchema = z.object({
  name: z
    .string()
    .min(1)
    .refine(
      (name) =>
        !name.includes("/") &&
        !name.includes("\\") &&
        !name.includes("\0") &&
        name !== "." &&
        name !== "..",
      "ADR 目录项名称越界或包含非法路径字符",
    ),
  kind: AdrEntryKindSchema,
});

export type AdrDirectoryEntry = z.infer<typeof AdrDirectoryEntrySchema>;

export const AdrDirectoryListingSchema = z.discriminatedUnion("exists", [
  z.object({ exists: z.literal(false) }),
  z.object({ exists: z.literal(true), entries: z.array(AdrDirectoryEntrySchema) }),
]);

export type AdrDirectoryListing = z.infer<typeof AdrDirectoryListingSchema>;

export const AdrFileContentSchema = z.string();

export interface AdrCheckSource {
  readonly adrDir?: string;
  readonly listAdrDirectory: () => Promise<AdrDirectoryListing>;
  readonly readAdrFileText: (name: string) => Promise<string>;
}

export interface AdrCheckResult {
  readonly ok: boolean;
  readonly checkedAdrCount: number;
  readonly violations: readonly AdrViolation[];
}

interface ParsedAdrFileName {
  readonly name: string;
  readonly filePath: string;
  readonly rawNumber: string;
  readonly number: number;
  readonly slug: string;
}

function formatAdrNumber(num: number): string {
  return String(num).padStart(4, "0");
}

export function parseAdrFileName(
  adrDir: string,
  name: string,
): ParsedAdrFileName | null {
  const match = /^(\d{4})-(.+)\.md$/u.exec(name);
  const rawNumber = match?.[1];
  const slug = match?.[2];
  if (rawNumber === undefined || slug === undefined) {
    return null;
  }
  if (
    /\s/u.test(slug) ||
    slug.startsWith("-") ||
    slug.endsWith("-") ||
    !/[\p{L}\p{N}]/u.test(slug)
  ) {
    return null;
  }
  const parsedNumber = Number(rawNumber);
  if (!Number.isSafeInteger(parsedNumber) || parsedNumber < 0) {
    return null;
  }
  return { name, filePath: `${adrDir}/${name}`, rawNumber, number: parsedNumber, slug };
}

function formatMissingRange(startInclusive: number, endInclusive: number): string {
  const count = endInclusive - startInclusive + 1;
  if (count <= 10) {
    const labels: string[] = [];
    for (let n = startInclusive; n <= endInclusive; n += 1) {
      labels.push(formatAdrNumber(n));
    }
    return labels.join("、");
  }
  return `${formatAdrNumber(startInclusive)}..${formatAdrNumber(endInclusive)}（共 ${String(count)} 个编号）`;
}

function groupPositiveAdrs(
  orderedAdrs: readonly ParsedAdrFileName[],
  violations: AdrViolation[],
): Map<number, ParsedAdrFileName[]> {
  const byPositiveNumber = new Map<number, ParsedAdrFileName[]>();
  for (const adr of orderedAdrs) {
    if (adr.number < 1) {
      violations.push({
        file: adr.filePath,
        line: 1,
        column: 1,
        message: `ADR 编号不能为 ${adr.rawNumber}，必须从 0001 起连续`,
      });
      continue;
    }
    const existing = byPositiveNumber.get(adr.number);
    if (existing !== undefined) {
      existing.push(adr);
    } else {
      byPositiveNumber.set(adr.number, [adr]);
    }
  }
  return byPositiveNumber;
}

function checkNumberingContinuity(
  orderedAdrs: readonly ParsedAdrFileName[],
  violations: AdrViolation[],
): void {
  const byPositiveNumber = groupPositiveAdrs(orderedAdrs, violations);
  let prevNumber = 0;

  for (const currNumber of [...byPositiveNumber.keys()].sort((a, b) => a - b)) {
    const group = byPositiveNumber.get(currNumber);
    const firstInGroup = group?.[0];
    if (group === undefined || firstInGroup === undefined) continue;

    if (currNumber > prevNumber + 1) {
      const missingDesc = formatMissingRange(prevNumber + 1, currNumber - 1);
      const prefix = prevNumber === 0 ? "ADR 编号未从 0001 开始" : "ADR 编号跳号";
      violations.push({
        file: firstInGroup.filePath,
        line: 1,
        column: 1,
        message: `${prefix}：缺少 ${missingDesc}（编号须从 0001 起连续）`,
      });
    }

    if (group.length > 1) {
      const allNames = group.map((item) => item.name).join("、");
      for (const dup of group.slice(1)) {
        violations.push({
          file: dup.filePath,
          line: 1,
          column: 1,
          message: `ADR 编号 ${dup.rawNumber} 重复（同号文件：${allNames}）`,
        });
      }
    }
    prevNumber = currNumber;
  }
}

function collectParsedAdrEntries(
  adrDir: string,
  entries: readonly AdrDirectoryEntry[],
  violations: AdrViolation[],
): readonly ParsedAdrFileName[] {
  const sortedEntries = [...entries].sort((a, b) => compareCodeUnitOrder(a.name, b.name));
  const parsedFiles: ParsedAdrFileName[] = [];

  for (const entry of sortedEntries) {
    const entryPath = `${adrDir}/${entry.name}`;
    if (entry.kind !== "file") {
      violations.push({
        file: entryPath,
        line: 1,
        column: 1,
        message: `${adrDir} 下只允许放置 NNNN-名字.md 格式的普通文件（当前条目类型为 ${entry.kind}）`,
      });
      continue;
    }
    const parsed = parseAdrFileName(adrDir, entry.name);
    if (parsed === null) {
      violations.push({
        file: entryPath,
        line: 1,
        column: 1,
        message: `文件名 "${entry.name}" 不符合 ADR 命名规范，必须为 NNNN-名字.md（4 位数字编号加连字符与非空名字）`,
      });
      continue;
    }
    parsedFiles.push(parsed);
  }
  return parsedFiles;
}

export async function checkAdrs(source: AdrCheckSource): Promise<AdrCheckResult> {
  const adrDir = source.adrDir ?? ADR_RELATIVE_DIR;
  const listing = AdrDirectoryListingSchema.parse(await source.listAdrDirectory());

  if (!listing.exists) {
    return {
      ok: false,
      checkedAdrCount: 0,
      violations: [{ file: adrDir, line: 1, column: 1, message: `ADR 目录 ${adrDir} 不存在` }],
    };
  }

  const violations: AdrViolation[] = [];
  const parsedFiles = collectParsedAdrEntries(adrDir, listing.entries, violations);
  if (parsedFiles.length === 0) {
    violations.push({
      file: adrDir,
      line: 1,
      column: 1,
      message: `${adrDir} 下没有合法的 ADR 文件，编号必须从 0001 起连续`,
    });
    return { ok: false, checkedAdrCount: 0, violations };
  }

  const orderedAdrs = [...parsedFiles].sort((a, b) =>
    a.number !== b.number ? a.number - b.number : compareCodeUnitOrder(a.name, b.name),
  );
  checkNumberingContinuity(orderedAdrs, violations);

  for (const adr of orderedAdrs) {
    let content: string;
    try {
      content = AdrFileContentSchema.parse(await source.readAdrFileText(adr.name));
    } catch (err: unknown) {
      violations.push({
        file: adr.filePath,
        line: 1,
        column: 1,
        message: `读取 ADR 文件失败：${formatUnknownError(err)}`,
      });
      continue;
    }
    violations.push(...validateAdrContent(adr.filePath, content));
  }

  return { ok: violations.length === 0, checkedAdrCount: orderedAdrs.length, violations };
}

export function createDefaultSource(
  cwd: string,
  adrRelativeDir = ADR_RELATIVE_DIR,
): AdrCheckSource {
  const fullAdrDir = join(cwd, adrRelativeDir);
  return {
    adrDir: adrRelativeDir,
    listAdrDirectory: async () => {
      let dirStats;
      try {
        dirStats = await lstat(fullAdrDir);
      } catch (err: unknown) {
        if (isEnoentError(err)) {
          return AdrDirectoryListingSchema.parse({ exists: false });
        }
        throw err;
      }
      if (!dirStats.isDirectory()) {
        throw new Error(`${adrRelativeDir} 不是目录`);
      }
      const dirents = await readdir(fullAdrDir, { withFileTypes: true });
      const rawEntries = dirents.map((dirent) => {
        const kind: AdrEntryKind = dirent.isFile()
          ? "file"
          : dirent.isDirectory()
            ? "directory"
            : dirent.isSymbolicLink()
              ? "symlink"
              : "other";
        return { name: dirent.name, kind };
      });
      return AdrDirectoryListingSchema.parse({ exists: true, entries: rawEntries });
    },
    readAdrFileText: async (name) => {
      const validated = AdrDirectoryEntrySchema.parse({ name, kind: "file" });
      const fullPath = join(fullAdrDir, validated.name);
      const fileStats = await lstat(fullPath);
      if (!fileStats.isFile()) throw new Error("目标不是普通文件");
      const buffer = await readFile(fullPath);
      if (buffer.includes(0)) throw new Error("文件包含空字节（二进制内容）");
      return AdrFileContentSchema.parse(new TextDecoder("utf-8", { fatal: true }).decode(buffer));
    },
  };
}

export function formatViolationReport(violations: readonly AdrViolation[]): string {
  return violations
    .map((v) => `${v.file}:${String(v.line)}:${String(v.column)}: ${v.message}`)
    .join("\n");
}

async function runCli(): Promise<void> {
  const result = await checkAdrs(createDefaultSource(process.cwd()));
  if (!result.ok) {
    process.stderr.write(
      `ADR 格式检查未通过，共 ${String(result.violations.length)} 处问题：\n${formatViolationReport(result.violations)}\n`,
    );
    process.exitCode = 1;
    return;
  }
  process.stdout.write(
    `ADR 格式检查通过：已核对 ${String(result.checkedAdrCount)} 页 ADR（编号连续且均含「${REQUIRED_SECTION_TITLE}」）。\n`,
  );
}

runCliIfMain(import.meta.url, "ADR 格式检查", runCli);
