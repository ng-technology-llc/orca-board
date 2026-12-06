import { realpathSync } from "node:fs";
import { lstat, readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

export const ADR_RELATIVE_DIR = "docs/adr";
export const REQUIRED_SECTION_TITLE = "考虑过的做法";

export const AdrEntryKindSchema = z.enum([
  "file",
  "directory",
  "symlink",
  "other",
]);

export type AdrEntryKind = z.infer<typeof AdrEntryKindSchema>;

/**
 * docs/adr 目录项校验：非空文件名，禁止路径分隔符、空字符与 . / .. 越界。
 */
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
  z.object({
    exists: z.literal(false),
  }),
  z.object({
    exists: z.literal(true),
    entries: z.array(AdrDirectoryEntrySchema),
  }),
]);

export type AdrDirectoryListing = z.infer<typeof AdrDirectoryListingSchema>;

export const AdrFileContentSchema = z.string();

export interface AdrViolation {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly message: string;
}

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

type ClassifiedLine =
  | {
      readonly kind: "heading";
      readonly lineNum: number;
      readonly indent: number;
      readonly level: number;
      readonly titleText: string;
      readonly rawLine: string;
    }
  | {
      readonly kind: "fence_delimiter";
      readonly lineNum: number;
    }
  | {
      readonly kind: "code_content";
      readonly lineNum: number;
      readonly rawLine: string;
    }
  | {
      readonly kind: "normal";
      readonly lineNum: number;
      readonly rawLine: string;
    };

function formatUnknownError(err: unknown): string {
  if (err instanceof Error) {
    return err.message;
  }
  if (typeof err === "string") {
    return err;
  }
  if (err === undefined) {
    return "未知错误";
  }
  return JSON.stringify(err);
}

function isEnoentError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    err.code === "ENOENT"
  );
}

function compareCodeUnitOrder(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  if (a > b) {
    return 1;
  }
  return 0;
}

function formatAdrNumber(num: number): string {
  return String(num).padStart(4, "0");
}

/**
 * 解析 NNNN-名字.md 文件名：要求 4 位数字编号、连字符、非空且无空白的名字与 .md 后缀。
 */
export function parseAdrFileName(
  adrDir: string,
  name: string,
): ParsedAdrFileName | null {
  const match = /^(\d{4})-(.+)\.md$/u.exec(name);
  if (match === null) {
    return null;
  }
  const rawNumber = match[1];
  const slug = match[2];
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
  return {
    name,
    filePath: `${adrDir}/${name}`,
    rawNumber,
    number: parsedNumber,
    slug,
  };
}

/**
 * 按 CommonMark ATX 标题规则剥离行首尾空白与可选的尾随关闭井号序列（空白 + 全 #）。
 */
function stripAtxClosingHashes(rawTitle: string): string {
  const trimmed = rawTitle.trim();
  if (trimmed.length === 0 || /^#+$/u.test(trimmed)) {
    return "";
  }
  return trimmed.replace(/[ \t]+#+$/u, "").trim();
}

/**
 * 按 CommonMark 围栏代码块与 ATX 标题规则对每行分类，避免代码块内的 # 注释干扰章节识别。
 */
function classifyMarkdownLines(
  lines: readonly string[],
): readonly ClassifiedLine[] {
  const result: ClassifiedLine[] = [];
  let activeFence: { readonly char: "`" | "~"; readonly length: number } | null =
    null;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx];
    if (line === undefined) {
      continue;
    }
    const lineNum = idx + 1;

    if (activeFence !== null) {
      const closeMatch =
        activeFence.char === "`"
          ? /^ {0,3}(`{3,})[ \t]*$/u.exec(line)
          : /^ {0,3}(~{3,})[ \t]*$/u.exec(line);
      const closeFenceMarks = closeMatch?.[1];
      if (
        closeFenceMarks !== undefined &&
        closeFenceMarks.length >= activeFence.length
      ) {
        activeFence = null;
        result.push({ kind: "fence_delimiter", lineNum });
      } else {
        result.push({ kind: "code_content", lineNum, rawLine: line });
      }
      continue;
    }

    const backtickFenceMatch = /^ {0,3}(`{3,})([^`]*)$/u.exec(line);
    const backtickMarks = backtickFenceMatch?.[1];
    if (backtickMarks !== undefined) {
      activeFence = { char: "`", length: backtickMarks.length };
      result.push({ kind: "fence_delimiter", lineNum });
      continue;
    }

    const tildeFenceMatch = /^ {0,3}(~{3,})(.*)$/u.exec(line);
    const tildeMarks = tildeFenceMatch?.[1];
    if (tildeMarks !== undefined) {
      activeFence = { char: "~", length: tildeMarks.length };
      result.push({ kind: "fence_delimiter", lineNum });
      continue;
    }

    const headingMatch = /^( {0,3})(#{1,6})(?:[ \t]+(.*)|[ \t]*)$/u.exec(line);
    const indentPart = headingMatch?.[1];
    const hashesPart = headingMatch?.[2];
    if (indentPart !== undefined && hashesPart !== undefined) {
      result.push({
        kind: "heading",
        lineNum,
        indent: indentPart.length,
        level: hashesPart.length,
        titleText: stripAtxClosingHashes(headingMatch?.[3] ?? ""),
        rawLine: line,
      });
      continue;
    }

    result.push({ kind: "normal", lineNum, rawLine: line });
  }

  return result;
}

function stripHtmlComments(text: string): string {
  const withoutClosed = text.replace(/<!--[\s\S]*?-->/gu, "");
  return withoutClosed.replace(/<!--[\s\S]*$/gu, "");
}

function isThematicBreak(trimmedLine: string): boolean {
  return (
    /^(?:-\s*){3,}$/u.test(trimmedLine) ||
    /^(?:\*\s*){3,}$/u.test(trimmedLine) ||
    /^(?:_\s*){3,}$/u.test(trimmedLine)
  );
}

/**
 * 剥离行首引用、无序/有序列表、空复选框等纯语法壳后，检查是否含有真实非空白文字。
 */
function isSubstantiveMarkdownLine(rawLine: string): boolean {
  let current = rawLine.trim();
  if (current.length === 0 || isThematicBreak(current)) {
    return false;
  }

  let changed = true;
  while (changed) {
    changed = false;
    const nextQuote = current.replace(/^>\s*/u, "");
    if (nextQuote !== current) {
      current = nextQuote.trim();
      changed = true;
    }

    const nextBullet = current.replace(/^(?:[-*+]|\d+[.)])(?:\s+|$)/u, "");
    if (nextBullet !== current) {
      current = nextBullet.trim();
      changed = true;
    }

    const nextCheckbox = current.replace(/^\[[ xX]\](?:\s+|$)/u, "");
    if (nextCheckbox !== current) {
      current = nextCheckbox.trim();
      changed = true;
    }
  }

  if (
    current.length === 0 ||
    isThematicBreak(current) ||
    /^`+$/u.test(current)
  ) {
    return false;
  }
  return true;
}

function hasSubstantiveSectionContent(
  sectionLines: readonly ClassifiedLine[],
): boolean {
  for (const item of sectionLines) {
    if (item.kind === "code_content" && item.rawLine.trim().length > 0) {
      return true;
    }
  }

  const proseLines: string[] = [];
  for (const item of sectionLines) {
    if (item.kind === "normal") {
      proseLines.push(item.rawLine);
    }
  }

  if (proseLines.length === 0) {
    return false;
  }

  const stripped = stripHtmlComments(proseLines.join("\n"));
  for (const line of stripped.split(/\r?\n/u)) {
    if (isSubstantiveMarkdownLine(line)) {
      return true;
    }
  }

  return false;
}

/**
 * 校验单页 ADR 内容：第 1 行必须为非空 `# 标题`，且包含非空的 `## 考虑过的做法` 一节。
 */
export function validateAdrContent(
  filePath: string,
  content: string,
): readonly AdrViolation[] {
  const violations: AdrViolation[] = [];

  if (content.startsWith("\uFEFF")) {
    violations.push({
      file: filePath,
      line: 1,
      column: 1,
      message: '文件开头包含 UTF-8 BOM，第 1 行必须直接以 "# 标题" 开头',
    });
  }

  const normalizedContent = content.startsWith("\uFEFF")
    ? content.slice(1)
    : content;
  const lines = normalizedContent.split(/\r?\n/u);
  const firstLine = lines[0] ?? "";

  if (firstLine.trim().length === 0) {
    violations.push({
      file: filePath,
      line: 1,
      column: 1,
      message: '第 1 行不能为空，必须是 "# 标题" 格式的一级标题',
    });
  } else {
    const h1Match = /^# +(.*)$/u.exec(firstLine);
    const rawH1Title = h1Match?.[1];
    if (rawH1Title === undefined) {
      violations.push({
        file: filePath,
        line: 1,
        column: 1,
        message: '第 1 行必须是 "# 标题" 格式的一级标题',
      });
    } else if (stripAtxClosingHashes(rawH1Title).length === 0) {
      violations.push({
        file: filePath,
        line: 1,
        column: 1,
        message: "第 1 行的一级标题内容不能为空",
      });
    }
  }

  const classified = classifyMarkdownLines(lines);
  const bodyItems = classified.filter(
    (item) =>
      !(item.lineNum === 1 && item.kind === "heading" && item.level === 1),
  );

  const targetHeadings = bodyItems.filter(
    (
      item,
    ): item is Extract<ClassifiedLine, { readonly kind: "heading" }> =>
      item.kind === "heading" &&
      item.level === 2 &&
      item.titleText === REQUIRED_SECTION_TITLE,
  );

  if (targetHeadings.length === 0) {
    const wrongLevelHeading = bodyItems.find(
      (
        item,
      ): item is Extract<ClassifiedLine, { readonly kind: "heading" }> =>
        item.kind === "heading" &&
        item.level !== 2 &&
        item.titleText === REQUIRED_SECTION_TITLE,
    );
    if (wrongLevelHeading !== undefined) {
      violations.push({
        file: filePath,
        line: wrongLevelHeading.lineNum,
        column: 1,
        message: `「${REQUIRED_SECTION_TITLE}」必须是二级标题 "## ${REQUIRED_SECTION_TITLE}"（当前为 ${"#".repeat(wrongLevelHeading.level)} 级标题）`,
      });
      return violations;
    }

    const missingSpaceLine = bodyItems.find(
      (item): item is Extract<ClassifiedLine, { readonly kind: "normal" }> =>
        item.kind === "normal" &&
        /^ {0,3}#{1,6}考虑过的做法[ \t#]*$/u.test(item.rawLine),
    );
    if (missingSpaceLine !== undefined) {
      violations.push({
        file: filePath,
        line: missingSpaceLine.lineNum,
        column: 1,
        message: `二级标题 "## ${REQUIRED_SECTION_TITLE}" 的 "##" 后必须有空格`,
      });
      return violations;
    }

    violations.push({
      file: filePath,
      line: 1,
      column: 1,
      message: `缺少 "## ${REQUIRED_SECTION_TITLE}" 一节`,
    });
    return violations;
  }

  const primaryHeading = targetHeadings[0];
  if (primaryHeading === undefined) {
    return violations;
  }

  for (const heading of targetHeadings) {
    if (!/^## +/u.test(heading.rawLine)) {
      violations.push({
        file: filePath,
        line: heading.lineNum,
        column: 1,
        message: `二级标题必须顶格写成 "## ${REQUIRED_SECTION_TITLE}"`,
      });
    }
  }

  for (let idx = 1; idx < targetHeadings.length; idx += 1) {
    const duplicate = targetHeadings[idx];
    if (duplicate !== undefined) {
      violations.push({
        file: filePath,
        line: duplicate.lineNum,
        column: 1,
        message: `"## ${REQUIRED_SECTION_TITLE}" 一节重复出现（首次出现在第 ${String(primaryHeading.lineNum)} 行）`,
      });
    }
  }

  for (const heading of targetHeadings) {
    const startPos = classified.findIndex(
      (item) => item.lineNum === heading.lineNum,
    );
    if (startPos === -1) {
      continue;
    }

    const sectionLines: ClassifiedLine[] = [];
    for (let idx = startPos + 1; idx < classified.length; idx += 1) {
      const item = classified[idx];
      if (item === undefined) {
        continue;
      }
      if (item.kind === "heading" && item.level <= 2) {
        break;
      }
      sectionLines.push(item);
    }

    if (!hasSubstantiveSectionContent(sectionLines)) {
      violations.push({
        file: filePath,
        line: heading.lineNum,
        column: 1,
        message: `"## ${REQUIRED_SECTION_TITLE}" 一节内容不能为空`,
      });
    }
  }

  return violations;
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

export async function checkAdrs(source: AdrCheckSource): Promise<AdrCheckResult> {
  const adrDir = source.adrDir ?? ADR_RELATIVE_DIR;
  const listing = AdrDirectoryListingSchema.parse(
    await source.listAdrDirectory(),
  );

  if (!listing.exists) {
    return {
      ok: false,
      checkedAdrCount: 0,
      violations: [
        {
          file: adrDir,
          line: 1,
          column: 1,
          message: `ADR 目录 ${adrDir} 不存在`,
        },
      ],
    };
  }

  const sortedEntries = [...listing.entries].sort((a, b) =>
    compareCodeUnitOrder(a.name, b.name),
  );

  const violations: AdrViolation[] = [];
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

  if (parsedFiles.length === 0) {
    violations.push({
      file: adrDir,
      line: 1,
      column: 1,
      message: `${adrDir} 下没有合法的 ADR 文件，编号必须从 0001 起连续`,
    });
    return {
      ok: false,
      checkedAdrCount: 0,
      violations,
    };
  }

  const orderedAdrs = [...parsedFiles].sort((a, b) => {
    if (a.number !== b.number) {
      return a.number - b.number;
    }
    return compareCodeUnitOrder(a.name, b.name);
  });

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

  const sortedPositiveNumbers = [...byPositiveNumber.keys()].sort(
    (a, b) => a - b,
  );

  let prevNumber = 0;
  for (const currNumber of sortedPositiveNumbers) {
    const group = byPositiveNumber.get(currNumber);
    const firstInGroup = group?.[0];
    if (group === undefined || firstInGroup === undefined) {
      continue;
    }

    if (currNumber > prevNumber + 1) {
      const missingDesc = formatMissingRange(prevNumber + 1, currNumber - 1);
      const prefix =
        prevNumber === 0 ? "ADR 编号未从 0001 开始" : "ADR 编号跳号";
      violations.push({
        file: firstInGroup.filePath,
        line: 1,
        column: 1,
        message: `${prefix}：缺少 ${missingDesc}（编号须从 0001 起连续）`,
      });
    }

    if (group.length > 1) {
      const allNames = group.map((item) => item.name).join("、");
      for (let idx = 1; idx < group.length; idx += 1) {
        const dup = group[idx];
        if (dup !== undefined) {
          violations.push({
            file: dup.filePath,
            line: 1,
            column: 1,
            message: `ADR 编号 ${dup.rawNumber} 重复（同号文件：${allNames}）`,
          });
        }
      }
    }

    prevNumber = currNumber;
  }

  for (const adr of orderedAdrs) {
    let content: string;
    try {
      content = AdrFileContentSchema.parse(
        await source.readAdrFileText(adr.name),
      );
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

  return {
    ok: violations.length === 0,
    checkedAdrCount: orderedAdrs.length,
    violations,
  };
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
        let kind: AdrEntryKind = "other";
        if (dirent.isFile()) {
          kind = "file";
        } else if (dirent.isDirectory()) {
          kind = "directory";
        } else if (dirent.isSymbolicLink()) {
          kind = "symlink";
        }
        return { name: dirent.name, kind };
      });

      return AdrDirectoryListingSchema.parse({
        exists: true,
        entries: rawEntries,
      });
    },

    readAdrFileText: async (name) => {
      const validatedEntry = AdrDirectoryEntrySchema.parse({
        name,
        kind: "file",
      });
      const fullPath = join(fullAdrDir, validatedEntry.name);
      const fileStats = await lstat(fullPath);
      if (!fileStats.isFile()) {
        throw new Error("目标不是普通文件");
      }
      const buffer = await readFile(fullPath);
      if (buffer.includes(0)) {
        throw new Error("文件包含空字节（二进制内容）");
      }
      const decoded = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
      return AdrFileContentSchema.parse(decoded);
    },
  };
}

export function formatViolationReport(
  violations: readonly AdrViolation[],
): string {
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

const entryArg = process.argv[1];
if (
  entryArg !== undefined &&
  realpathSync(fileURLToPath(import.meta.url)) === realpathSync(entryArg)
) {
  runCli().catch((err: unknown) => {
    process.stderr.write(`ADR 格式检查执行失败：${formatUnknownError(err)}\n`);
    process.exitCode = 1;
  });
}
