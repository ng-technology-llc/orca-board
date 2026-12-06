import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  AdrDirectoryListingSchema,
  checkAdrs,
  createDefaultSource,
  formatViolationReport,
  type AdrCheckSource,
  type AdrEntryKind,
} from "./check-adr.ts";

function createMemoryAdrSource(options: {
  readonly exists?: boolean;
  readonly files?: Readonly<Record<string, string>>;
  readonly nonFileEntries?: ReadonlyArray<{
    readonly name: string;
    readonly kind: Exclude<AdrEntryKind, "file">;
  }>;
}): AdrCheckSource {
  const exists = options.exists ?? true;
  const files = options.files ?? {};
  const nonFileEntries = options.nonFileEntries ?? [];

  return {
    listAdrDirectory: () => {
      if (!exists) {
        return Promise.resolve({ exists: false });
      }
      const fileEntries: Array<{
        readonly name: string;
        readonly kind: AdrEntryKind;
      }> = Object.keys(files).map((name) => ({
        name,
        kind: "file",
      }));
      return Promise.resolve({
        exists: true,
        entries: [...fileEntries, ...nonFileEntries],
      });
    },
    readAdrFileText: (name) => {
      const text = files[name];
      if (text === undefined) {
        return Promise.reject(new Error(`未找到模拟文件: ${name}`));
      }
      return Promise.resolve(text);
    },
  };
}

function validAdrDoc(title = "示例架构决定"): string {
  return [
    `# ${title}`,
    "",
    "这是决定正文。",
    "",
    "## 考虑过的做法",
    "",
    "- **备选方案甲**：实现简单，但扩展性不足。",
    "",
    "## 后果",
    "",
    "- 需要维护配套检查。",
  ].join("\n");
}

describe("checkAdrs", () => {
  it("正常通过：连续编号、标题合规、含子标题与代码块注释的「考虑过的做法」均通过", async () => {
    const source = createMemoryAdrSource({
      files: {
        "0001-first-decision.md": validAdrDoc("第一项决定"),
        "0002-with-code-fence.md": [
          "# 处理工单 #3 与 C#",
          "",
          "决定说明。",
          "",
          "## 考虑过的做法",
          "",
          "### 方案一：用脚本直接扫",
          "",
          "```bash",
          "# 代码块里的一级注释不应截断本节",
          "## 代码块里的二级注释也不算新章节",
          "echo ok",
          "```",
          "",
          "## 后果",
          "",
          "- 结构清晰。",
        ].join("\n"),
        "0003-prose-section.md": [
          "# 第三项决定 ###",
          "",
          "## 考虑过的做法",
          "",
          "对比过引入外部解析库，因增加额外依赖未采用。",
        ].join("\r\n"),
      },
    });

    const result = await checkAdrs(source);
    expect(result.ok).toBe(true);
    expect(result.checkedAdrCount).toBe(3);
    expect(result.violations).toEqual([]);
  });

  it("真实仓库 docs/adr 下现有 ADR 全部通过检查", async () => {
    const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
    const result = await checkAdrs(createDefaultSource(repoRoot));
    expect(result.ok).toBe(true);
    expect(result.checkedAdrCount).toBeGreaterThanOrEqual(6);
    expect(result.violations).toEqual([]);
  });

  it("缺标题：文件为空、首行空行、非一级标题、漏空格、空标题或含 BOM 时失败", async () => {
    const source = createMemoryAdrSource({
      files: {
        "0001-empty-file.md": "",
        "0002-leading-blank.md": `\n${validAdrDoc("首行前多了空行")}`,
        "0003-plain-text.md": [
          "没有井号的普通文字",
          "",
          "## 考虑过的做法",
          "",
          "- 备选方案说明。",
        ].join("\n"),
        "0004-h2-first.md": [
          "## 二级标题不能当首行",
          "",
          "## 考虑过的做法",
          "",
          "- 备选方案说明。",
        ].join("\n"),
        "0005-no-space-h1.md": [
          "#漏了空格的标题",
          "",
          "## 考虑过的做法",
          "",
          "- 备选方案说明。",
        ].join("\n"),
        "0006-blank-h1.md": [
          "# ###",
          "",
          "## 考虑过的做法",
          "",
          "- 备选方案说明。",
        ].join("\n"),
        "0007-utf8-bom.md": `\uFEFF${validAdrDoc("带 BOM 的标题")}`,
      },
    });

    const result = await checkAdrs(source);
    expect(result.ok).toBe(false);
    expect(
      result.violations.map((v) => ({ file: v.file, line: v.line })),
    ).toEqual([
      { file: "docs/adr/0001-empty-file.md", line: 1 },
      { file: "docs/adr/0001-empty-file.md", line: 1 },
      { file: "docs/adr/0002-leading-blank.md", line: 1 },
      { file: "docs/adr/0003-plain-text.md", line: 1 },
      { file: "docs/adr/0004-h2-first.md", line: 1 },
      { file: "docs/adr/0005-no-space-h1.md", line: 1 },
      { file: "docs/adr/0006-blank-h1.md", line: 1 },
      { file: "docs/adr/0007-utf8-bom.md", line: 1 },
    ]);
    const report = formatViolationReport(result.violations);
    expect(report).toContain("docs/adr/0003-plain-text.md:1:1:");
    expect(report).toContain("一级标题");
  });

  it("缺这一节：未写「考虑过的做法」、仅在代码块内出现、层级写错或漏空格时失败", async () => {
    const source = createMemoryAdrSource({
      files: {
        "0001-missing-section.md": [
          "# 缺少章节的决定",
          "",
          "只有正文和后果。",
          "",
          "## 后果",
          "",
          "- 无法知晓对比过哪些路。",
        ].join("\n"),
        "0002-only-in-code-block.md": [
          "# 代码块里伪造章节",
          "",
          "```markdown",
          "## 考虑过的做法",
          "- 这只是代码示例，不是真章节",
          "```",
        ].join("\n"),
        "0003-wrong-heading-level.md": [
          "# 层级写成了三级标题",
          "",
          "### 考虑过的做法",
          "",
          "- 备选方案甲。",
        ].join("\n"),
        "0004-no-space-after-hashes.md": [
          "# 井号后漏了空格",
          "",
          "##考虑过的做法",
          "",
          "- 备选方案甲。",
        ].join("\n"),
      },
    });

    const result = await checkAdrs(source);
    expect(result.ok).toBe(false);
    expect(result.violations).toHaveLength(4);
    expect(result.violations[0]).toMatchObject({
      file: "docs/adr/0001-missing-section.md",
      line: 1,
    });
    expect(result.violations[0]?.message).toContain("缺少");
    expect(result.violations[1]).toMatchObject({
      file: "docs/adr/0002-only-in-code-block.md",
      line: 1,
    });
    expect(result.violations[1]?.message).toContain("缺少");
    expect(result.violations[2]).toMatchObject({
      file: "docs/adr/0003-wrong-heading-level.md",
      line: 3,
    });
    expect(result.violations[2]?.message).toContain("二级标题");
    expect(result.violations[3]).toMatchObject({
      file: "docs/adr/0004-no-space-after-hashes.md",
      line: 3,
    });
    expect(result.violations[3]?.message).toContain("空格");
  });

  it("这一节是空的：文末留空、紧接下一节、仅含注释或空列表占位符、以及章节重复时失败", async () => {
    const source = createMemoryAdrSource({
      files: {
        "0001-eof-empty.md": [
          "# 文末空章节",
          "",
          "## 考虑过的做法",
          "",
          "   ",
        ].join("\n"),
        "0002-next-h2-immediately.md": [
          "# 紧接下一节",
          "",
          "## 考虑过的做法",
          "",
          "## 后果",
          "",
          "- 后果有字但上一节没字。",
        ].join("\n"),
        "0003-comment-and-empty-bullets.md": [
          "# 只有注释和空列表壳",
          "",
          "## 考虑过的做法",
          "",
          "<!-- 以后再补 -->",
          "---",
          "- ",
          "1. ",
          "> [ ] ",
          "```ts",
          "   ",
          "```",
          "### 只列了子标题大纲忘了填内容",
        ].join("\n"),
        "0004-duplicate-section.md": [
          "# 重复章节",
          "",
          "## 考虑过的做法",
          "",
          "- 方案甲。",
          "",
          "## 考虑过的做法",
          "",
          "- 方案乙。",
        ].join("\n"),
      },
    });

    const result = await checkAdrs(source);
    expect(result.ok).toBe(false);
    expect(result.violations).toHaveLength(4);
    expect(result.violations[0]).toMatchObject({
      file: "docs/adr/0001-eof-empty.md",
      line: 3,
    });
    expect(result.violations[0]?.message).toContain("不能为空");
    expect(result.violations[1]).toMatchObject({
      file: "docs/adr/0002-next-h2-immediately.md",
      line: 3,
    });
    expect(result.violations[1]?.message).toContain("不能为空");
    expect(result.violations[2]).toMatchObject({
      file: "docs/adr/0003-comment-and-empty-bullets.md",
      line: 3,
    });
    expect(result.violations[2]?.message).toContain("不能为空");
    expect(result.violations[3]).toMatchObject({
      file: "docs/adr/0004-duplicate-section.md",
      line: 7,
    });
    expect(result.violations[3]?.message).toContain("重复");
  });

  it("重号：存在相同 4 位编号的多页 ADR 时失败并列出同号文件", async () => {
    const source = createMemoryAdrSource({
      files: {
        "0001-first.md": validAdrDoc("第一项"),
        "0002-alpha.md": validAdrDoc("二号甲"),
        "0002-beta.md": validAdrDoc("二号乙"),
        "0003-third.md": validAdrDoc("第三项"),
      },
    });

    const result = await checkAdrs(source);
    expect(result.ok).toBe(false);
    expect(result.violations).toHaveLength(1);
    expect(result.violations[0]).toMatchObject({
      file: "docs/adr/0002-beta.md",
      line: 1,
    });
    expect(result.violations[0]?.message).toContain("0002 重复");
    expect(result.violations[0]?.message).toContain("0002-alpha.md");
    expect(result.violations[0]?.message).toContain("0002-beta.md");
  });

  it("跳号：中间缺号、未从 0001 起算或使用 0000 编号时失败", async () => {
    const gapInMiddle = createMemoryAdrSource({
      files: {
        "0001-first.md": validAdrDoc("第一项"),
        "0003-third.md": validAdrDoc("跳过二号"),
        "0006-sixth.md": validAdrDoc("跳过四五号"),
      },
    });
    const middleResult = await checkAdrs(gapInMiddle);
    expect(middleResult.ok).toBe(false);
    expect(middleResult.violations).toHaveLength(2);
    expect(middleResult.violations[0]).toMatchObject({
      file: "docs/adr/0003-third.md",
      line: 1,
    });
    expect(middleResult.violations[0]?.message).toContain("0002");
    expect(middleResult.violations[1]).toMatchObject({
      file: "docs/adr/0006-sixth.md",
      line: 1,
    });
    expect(middleResult.violations[1]?.message).toContain("0004、0005");

    const missingStart = createMemoryAdrSource({
      files: {
        "0002-second.md": validAdrDoc("从二号起"),
        "0003-third.md": validAdrDoc("第三项"),
      },
    });
    const startResult = await checkAdrs(missingStart);
    expect(startResult.ok).toBe(false);
    expect(startResult.violations).toHaveLength(1);
    expect(startResult.violations[0]).toMatchObject({
      file: "docs/adr/0002-second.md",
      line: 1,
    });
    expect(startResult.violations[0]?.message).toContain("0001");

    const zeroNumber = createMemoryAdrSource({
      files: {
        "0000-zero.md": validAdrDoc("零号违规"),
        "0001-first.md": validAdrDoc("一号正常"),
      },
    });
    const zeroResult = await checkAdrs(zeroNumber);
    expect(zeroResult.ok).toBe(false);
    expect(zeroResult.violations).toHaveLength(1);
    expect(zeroResult.violations[0]).toMatchObject({
      file: "docs/adr/0000-zero.md",
      line: 1,
    });
    expect(zeroResult.violations[0]?.message).toContain("0000");
  });

  it("目录缺失、空目录、非普通文件或文件名不符合 NNNN-名字.md 时拦截", async () => {
    const missingDir = await checkAdrs(
      createMemoryAdrSource({ exists: false }),
    );
    expect(missingDir.ok).toBe(false);
    expect(missingDir.violations[0]?.message).toContain("不存在");

    const emptyDir = await checkAdrs(createMemoryAdrSource({ files: {} }));
    expect(emptyDir.ok).toBe(false);
    expect(emptyDir.violations[0]?.message).toContain("没有合法的 ADR 文件");

    const badNames = await checkAdrs(
      createMemoryAdrSource({
        files: {
          "0001-valid.md": validAdrDoc("合规文件"),
          "README.md": validAdrDoc("杂项说明"),
          "002-three-digits.md": validAdrDoc("三位数字"),
          "0003-.md": validAdrDoc("空名字"),
        },
        nonFileEntries: [{ name: "archive", kind: "directory" }],
      }),
    );
    expect(badNames.ok).toBe(false);
    expect(badNames.violations.map((v) => v.file)).toEqual([
      "docs/adr/0003-.md",
      "docs/adr/002-three-digits.md",
      "docs/adr/README.md",
      "docs/adr/archive",
    ]);
  });
});

describe("外部输入 Zod 校验", () => {
  it("AdrDirectoryListingSchema 拒绝空名、路径分隔符与 .. 越界", () => {
    expect(
      AdrDirectoryListingSchema.parse({
        exists: true,
        entries: [{ name: "0001-ok.md", kind: "file" }],
      }),
    ).toEqual({
      exists: true,
      entries: [{ name: "0001-ok.md", kind: "file" }],
    });

    expect(() =>
      AdrDirectoryListingSchema.parse({
        exists: true,
        entries: [{ name: "", kind: "file" }],
      }),
    ).toThrow(z.ZodError);

    expect(() =>
      AdrDirectoryListingSchema.parse({
        exists: true,
        entries: [{ name: "../secret.md", kind: "file" }],
      }),
    ).toThrow(z.ZodError);

    expect(() =>
      AdrDirectoryListingSchema.parse({
        exists: true,
        entries: [{ name: "sub/0001-a.md", kind: "file" }],
      }),
    ).toThrow(z.ZodError);
  });
});
