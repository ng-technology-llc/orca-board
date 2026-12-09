import { expect, it } from "vitest";
import { checkGlossary, formatViolationReport } from "./check-glossary.ts";
import { SAMPLE_GLOSSARY, createMemoryGlossarySource } from "./test-fixture.ts";

const EXPECTED_FORBIDDEN_LINES: readonly string[] = [
  "docs/guide.md:2:4: 出现词汇表「别说」的词「面板」，请改用「看板」",
  "docs/guide.md:2:13: 出现词汇表「别说」的词「pane」，请改用「终端」",
  "docs/guide.md:2:21: 出现词汇表「别说」的词「聊天记录」，请改用「对话」",
  "docs/guide.md:2:26: 出现词汇表「别说」的词「前端」，请改用「看板」",
  "docs/guide.md:2:29: 出现词汇表「别说」的词「GUI」，请改用「看板」",
  "docs/guide.md:2:36: 出现词汇表「别说」的词「用户」，请改用「交办人」",
  "docs/guide.md:2:40: 出现词汇表「别说」的词「Notification」，请改用「提醒」",
  "docs/guide.md:3:10: 出现词汇表「别说」的词「老板」，请改用「交办人」",
  "docs/guide.md:3:13: 出现词汇表「别说」的词「通知」，请改用「提醒」",
  ".github/ISSUE_TEMPLATE/bug.md:1:11: 出现词汇表「别说」的词「标签页」，请改用「终端」",
  ".github/ISSUE_TEMPLATE/ask.yml:2:16: 出现词汇表「别说」的词「用户」，请改用「交办人」",
  ".github/ISSUE_TEMPLATE/ask.yml:2:20: 出现词汇表「别说」的词「提问」，请改用「问题」",
  "src/board/Header.tsx:2:21: 出现词汇表「别说」的词「pane」，请改用「终端」",
  "src/board/Header.tsx:3:39: 出现词汇表「别说」的词「道题」，请改用「问题」",
  "src/board/Header.tsx:4:24: 出现词汇表「别说」的词「面板」，请改用「看板」",
  "src/board/Header.tsx:4:41: 出现词汇表「别说」的词「通知」，请改用「提醒」",
  "src/board/Header.tsx:4:60: 出现词汇表「别说」的词「老板」，请改用「交办人」",
  "public/board.html:1:33: 出现词汇表「别说」的词「面板」，请改用「看板」",
  "public/board.html:1:38: 出现词汇表「别说」的词「窗格」，请改用「终端」",
];

it("命中别说的词：文档、工单模板、HTML 与看板文字违规时失败并指出文件、行号与替换词", async () => {
  const source = createMemoryGlossarySource({
    "GLOSSARY.md": SAMPLE_GLOSSARY,
    "docs/guide.md": [
      "# 说明",
      "点击「面板」查看每个 `pane` 里的聊天记录，前端/GUI 也会给用户发 Notification。",
      "整句删除线 ~~给老板发通知~~ 不算单个词元点名，照样拦截。",
    ].join("\n"),
    ".github/ISSUE_TEMPLATE/bug.md": "复现步骤：切到第二个标签页。\n",
    ".github/ISSUE_TEMPLATE/ask.yml": ["name: 反馈", "description: 方便用户提交提问"].join("\n"),
    "src/board/Header.tsx": [
      "export function Header(count: number): unknown {",
      '  const tip = "第一行\\npane";',
      "  const banner = `还有 ${String(count)} 道题等你答`;",
      '  return <div title="打开面板" aria-label="新通知">{tip}{banner}欢迎老板</div>;',
      "}",
    ].join("\n"),
    "public/board.html": '<button data-icon="🔔" title="打开面板">查看窗格</button>\n',
  });

  const result = await checkGlossary(source);
  expect(result.ok).toBe(false);
  const report = formatViolationReport(result.violations);
  for (const expectedLine of EXPECTED_FORBIDDEN_LINES) {
    expect(report).toContain(expectedLine);
  }
});

it("别说的词是正式词的一部分或与正式词共享词界时不误报，而更长的禁用词包含正式词时仍拦截", async () => {
  const glossaryWithContainment = [
    "# 词汇表",
    "",
    "**问题**：",
    "要交办人拿主意的事。",
    "_别说_：题、道题、提问",
    "",
    "**对话**：",
    "完整往来内容。",
    "_别说_：会话记录",
    "",
    "**归档**：",
    "收起历史内容。",
    "_别说_：对话归档",
    "",
    "**答题卡**：",
    "集中回答问题的卡片。",
  ].join("\n");

  const passResult = await checkGlossary(
    createMemoryGlossarySource({
      "GLOSSARY.md": glossaryWithContainment,
      "docs/ok.md": ["这里有 3 个问题，都在答题卡上集中处理。", "遇到拿不准的事直接提问题，不要憋着。"].join("\n"),
    }),
  );
  expect(passResult.ok).toBe(true);
  expect(passResult.violations).toEqual([]);

  const failResult = await checkGlossary(
    createMemoryGlossarySource({
      "GLOSSARY.md": glossaryWithContainment,
      "docs/bad.md": ["这题还没定。", "向他提问问题。", "打开对话归档。"].join("\n"),
    }),
  );
  expect(failResult.ok).toBe(false);
  expect(failResult.violations).toEqual([
    { file: "docs/bad.md", line: 1, column: 2, message: "出现词汇表「别说」的词「题」，请改用「问题」" },
    { file: "docs/bad.md", line: 2, column: 3, message: "出现词汇表「别说」的词「提问」，请改用「问题」" },
    { file: "docs/bad.md", line: 3, column: 3, message: "出现词汇表「别说」的词「对话归档」，请改用「归档」" },
  ]);
});

it("词汇表自身的 _别说_：行不报，但词汇表释义正文若误用禁用词仍会拦截", async () => {
  const cleanResult = await checkGlossary(
    createMemoryGlossarySource({ "GLOSSARY.md": SAMPLE_GLOSSARY }),
  );
  expect(cleanResult.ok).toBe(true);
  expect(cleanResult.violations).toEqual([]);

  const leakyResult = await checkGlossary(
    createMemoryGlossarySource({
      "GLOSSARY.md": [
        "# 词汇表",
        "",
        "**交办人**：",
        "在前端界面上拍板的人。",
        "_别说_：老板、用户",
        "",
        "**看板**：",
        "交办人看和管的界面。",
        "_别说_：前端、面板",
      ].join("\n"),
    }),
  );
  expect(leakyResult.ok).toBe(false);
  expect(leakyResult.violations).toEqual([
    { file: "GLOSSARY.md", line: 4, column: 2, message: "出现词汇表「别说」的词「前端」，请改用「看板」" },
  ]);
});

it("含空格的别说词在转义掩码后不漏检，且对象纯英文键名放行、属性值照常拦截", async () => {
  const glossaryWithSpaceAvoid = [
    "# 词汇表",
    "",
    "**终端**：",
    "单个终端。",
    "_别说_：pane、旧  词",
  ].join("\n");

  const result = await checkGlossary(
    createMemoryGlossarySource({
      "GLOSSARY.md": glossaryWithSpaceAvoid,
      "src/app.ts": [
        'export const obj = { "pane": "打开 pane", ok: "旧\\n词" };',
      ].join("\n"),
    }),
  );
  expect(result.ok).toBe(false);
  expect(result.violations).toEqual([
    { file: "src/app.ts", line: 1, column: 34, message: "出现词汇表「别说」的词「pane」，请改用「终端」" },
    { file: "src/app.ts", line: 1, column: 46, message: "出现词汇表「别说」的词「旧  词」，请改用「终端」" },
  ]);
});

it("多文件并发读取时报错仍按路径码点顺序稳定输出且只统计可读文件", async () => {
  const files: Readonly<Record<string, string>> = {
    "GLOSSARY.md": SAMPLE_GLOSSARY,
    "docs/c.md": "这里用了面板。\n",
    "docs/a.md": "这里用了老板。\n",
    "docs/b.md": "合规正文。\n",
  };
  let releaseA: (() => void) | undefined;
  const gateA = new Promise<void>((resolveGate) => {
    releaseA = resolveGate;
  });
  const result = await checkGlossary({
    listRepoFiles: () => Promise.resolve(["docs/c.md", "docs/missing.md", "docs/a.md", "docs/b.md"]),
    readFileText: async (filePath) => {
      if (filePath === "docs/a.md") {
        await gateA;
      } else if (filePath === "docs/c.md") {
        releaseA?.();
      }
      return files[filePath] ?? null;
    },
  });
  expect(result.ok).toBe(false);
  expect(result.checkedFileCount).toBe(4);
  expect(result.violations.map((v) => v.file)).toEqual(["docs/a.md", "docs/c.md"]);
});
