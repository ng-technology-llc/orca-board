import { expect, it } from "vitest";
import {
  checkAdrs,
  formatViolationReport,
  type AdrCheckSource,
} from "./check-adr.ts";

function createFileMapSource(files: Readonly<Record<string, string>>): AdrCheckSource {
  return {
    listAdrDirectory: () =>
      Promise.resolve({
        exists: true,
        entries: Object.keys(files).map((name) => ({ name, kind: "file" })),
      }),
    readAdrFileText: (name) => {
      const text = files[name];
      return text === undefined
        ? Promise.reject(new Error(`未找到模拟文件: ${name}`))
        : Promise.resolve(text);
    },
  };
}

function validAdrDoc(title: string): string {
  return [`# ${title}`, "", "## 考虑过的做法", "", "- 备选方案说明。"].join("\n");
}

it("缺标题：文件为空、首行空行、非一级标题、漏空格、空标题或含 BOM 时失败", async () => {
  const result = await checkAdrs(
    createFileMapSource({
      "0001-empty-file.md": "",
      "0002-leading-blank.md": `\n${validAdrDoc("首行前多了空行")}`,
      "0003-plain-text.md": ["没有井号的普通文字", "", "## 考虑过的做法", "", "- 备选方案说明。"].join("\n"),
      "0004-h2-first.md": ["## 二级标题不能当首行", "", "## 考虑过的做法", "", "- 备选方案说明。"].join("\n"),
      "0005-no-space-h1.md": ["#漏了空格的标题", "", "## 考虑过的做法", "", "- 备选方案说明。"].join("\n"),
      "0006-blank-h1.md": ["# ###", "", "## 考虑过的做法", "", "- 备选方案说明。"].join("\n"),
      "0007-utf8-bom.md": `\uFEFF${validAdrDoc("带 BOM 的标题")}`,
    }),
  );

  expect(result.ok).toBe(false);
  expect(result.violations.map((v) => ({ file: v.file, line: v.line }))).toEqual([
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
  const result = await checkAdrs(
    createFileMapSource({
      "0001-missing-section.md": ["# 缺少章节的决定", "", "只有正文和后果。", "", "## 后果", "", "- 说明。"].join("\n"),
      "0002-only-in-code-block.md": ["# 代码块里伪造章节", "", "```markdown", "## 考虑过的做法", "- 示例", "```"].join("\n"),
      "0003-wrong-heading-level.md": ["# 层级写成了三级标题", "", "### 考虑过的做法", "", "- 备选方案甲。"].join("\n"),
      "0004-no-space-after-hashes.md": ["# 井号后漏了空格", "", "##考虑过的做法", "", "- 备选方案甲。"].join("\n"),
    }),
  );

  expect(result.ok).toBe(false);
  expect(result.violations).toHaveLength(4);
  expect(result.violations[0]).toMatchObject({ file: "docs/adr/0001-missing-section.md", line: 1 });
  expect(result.violations[0]?.message).toContain("缺少");
  expect(result.violations[1]).toMatchObject({ file: "docs/adr/0002-only-in-code-block.md", line: 1 });
  expect(result.violations[1]?.message).toContain("缺少");
  expect(result.violations[2]).toMatchObject({ file: "docs/adr/0003-wrong-heading-level.md", line: 3 });
  expect(result.violations[2]?.message).toContain("二级标题");
  expect(result.violations[3]).toMatchObject({ file: "docs/adr/0004-no-space-after-hashes.md", line: 3 });
  expect(result.violations[3]?.message).toContain("空格");
});

it("这一节是空的：文末留空、紧接下一节、仅含注释或空列表占位符、以及章节重复时失败", async () => {
  const result = await checkAdrs(
    createFileMapSource({
      "0001-eof-empty.md": ["# 文末空章节", "", "## 考虑过的做法", "", "   "].join("\n"),
      "0002-next-h2-immediately.md": ["# 紧接下一节", "", "## 考虑过的做法", "", "## 后果", "", "- 有字。"].join("\n"),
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
    }),
  );

  expect(result.ok).toBe(false);
  expect(result.violations).toHaveLength(4);
  expect(result.violations[0]).toMatchObject({ file: "docs/adr/0001-eof-empty.md", line: 3 });
  expect(result.violations[0]?.message).toContain("不能为空");
  expect(result.violations[1]).toMatchObject({ file: "docs/adr/0002-next-h2-immediately.md", line: 3 });
  expect(result.violations[1]?.message).toContain("不能为空");
  expect(result.violations[2]).toMatchObject({ file: "docs/adr/0003-comment-and-empty-bullets.md", line: 3 });
  expect(result.violations[2]?.message).toContain("不能为空");
  expect(result.violations[3]).toMatchObject({ file: "docs/adr/0004-duplicate-section.md", line: 7 });
  expect(result.violations[3]?.message).toContain("重复");
});
