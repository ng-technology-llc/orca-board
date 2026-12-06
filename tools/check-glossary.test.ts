import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  checkGlossary,
  classifyScanTarget,
  createDefaultSource,
  formatViolationReport,
  RepoFileListSchema,
  type GlossaryCheckSource,
} from "./check-glossary.ts";

function createMemoryGlossarySource(
  files: Readonly<Record<string, string | null>>,
  glossaryPath = "GLOSSARY.md",
): GlossaryCheckSource {
  return {
    glossaryPath,
    listRepoFiles: () => Promise.resolve(Object.keys(files)),
    readFileText: (filePath) => Promise.resolve(files[filePath] ?? null),
  };
}

const SAMPLE_GLOSSARY = [
  "# 词汇表",
  "",
  "项目核心概念说明。",
  "",
  "## 人与交互",
  "",
  "**交办人**：",
  "最后拍板的人。",
  "_别说_：老板、用户",
  "",
  "**对话**：",
  "一来一回的全部内容。",
  "_别说_：会话记录、聊天记录、transcript",
  "",
  "**问题**：",
  "要交办人拿主意的一件事。",
  "_别说_：题、道题、提问",
  "",
  "**提醒**：",
  "卡住或干完时告诉交办人的那一下。",
  "_别说_：通知、notification",
  "",
  "**看板**：",
  "交办人看和管的界面。",
  "_别说_：前端、GUI、面板",
  "",
  "**终端**：",
  "跑程序或 AI 的终端。",
  "_别说_：窗格、pane、标签页",
  "",
  "**答题卡**：",
  "看板上集中回答问题的地方（本词条无别说行，仍作为正式词受保护）。",
].join("\n");

describe("checkGlossary", () => {
  it("正常通过：合规文档、工单模板、HTML 与看板组件源码全部通过", async () => {
    const source = createMemoryGlossarySource({
      "GLOSSARY.md": SAMPLE_GLOSSARY,
      "AGENTS.md": "# 规矩\n\n看板和后台共用一套接口，所有问题由交办人拍板。\n",
      "docs/decisions.md":
        "1. 界面叫「看板」，不搬旧工具的「~~窗格~~、~~标签页~~」。\n",
      "docs/adr/0001-arch.md": [
        "# 架构决定",
        "",
        "读取 `transcript.jsonl` 时先做校验，链接 https://example.com/api/Notification.json 原样保留。",
        "命令行参数 `--pane` 与 `select-pane`、单词 `panel` 不属于禁用词误用。",
        "",
        "```ts",
        "interface PaneState { readonly transcript: string; }",
        "```",
      ].join("\n"),
      ".github/ISSUE_TEMPLATE/feature.yml": [
        "name: 新需求",
        "description: 提交给交办人拍板的功能建议 # 模板注释",
        "body:",
        "  - type: textarea",
        "    attributes:",
        "      label: 问题背景",
        "      placeholder: 说明在看板或终端里要解决什么事",
      ].join("\n"),
      "index.html": [
        "<!doctype html>",
        '<html lang="zh-CN">',
        "  <head>",
        '    <meta name="description" content="orca-board 看板" />',
        "    <title>看板</title>",
        "    <style>.pane { display: flex; }</style>",
        "  </head>",
        "  <body>",
        '    <!-- 注释里的用户与面板不展示给交办人 -->',
        '    <div id="pane" class="pane" data-pane="main" aria-label="主看板">终端就绪</div>',
        "  </body>",
        "</html>",
      ].join("\n"),
      "src/board/BoardView.tsx": [
        'import { loadPane } from "./pane-loader.ts";',
        "",
        'type WireKind = "notification" | "snapshot";',
        "",
        "interface BoardProps {",
        "  readonly transcript: readonly string[];",
        "  readonly notificationCount: number;",
        "}",
        "",
        "export function BoardView(props: BoardProps): unknown {",
        "  const pane = loadPane(props.transcript);",
        "  const summary = `当前共 ${String(props.notificationCount)} 条提醒`;",
        "  return (",
        '    <section className={`pane ${pane}`} data-testid="pane-box" aria-label="对话列表">',
        "      <h1>交办人看板</h1>",
        "      <p>{summary}</p>",
        "    </section>",
        "  );",
        "}",
      ].join("\n"),
    });

    const result = await checkGlossary(source);
    expect(result.ok).toBe(true);
    expect(result.formalTermCount).toBe(7);
    expect(result.avoidTermCount).toBe(16);
    expect(result.checkedFileCount).toBe(7);
    expect(result.violations).toEqual([]);
  });

  it("真实仓库现有文件全部通过词汇表检查", async () => {
    const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
    const result = await checkGlossary(createDefaultSource(repoRoot));
    expect(result.ok).toBe(true);
    expect(result.formalTermCount).toBeGreaterThanOrEqual(8);
    expect(result.avoidTermCount).toBeGreaterThanOrEqual(18);
    expect(result.violations).toEqual([]);
  });

  it("命中别说的词：文档、工单模板、HTML 与看板文字违规时失败并指出文件、行号与替换词", async () => {
    const source = createMemoryGlossarySource({
      "GLOSSARY.md": SAMPLE_GLOSSARY,
      "docs/guide.md": [
        "# 说明",
        "点击「面板」查看每个 `pane` 里的聊天记录，前端/GUI 也会给用户发 Notification。",
        "整句删除线 ~~给老板发通知~~ 不算单个词元点名，照样拦截。",
      ].join("\n"),
      ".github/ISSUE_TEMPLATE/bug.md": "复现步骤：切到第二个标签页。\n",
      ".github/ISSUE_TEMPLATE/ask.yml": [
        "name: 反馈",
        "description: 方便用户提交提问",
      ].join("\n"),
      "src/board/Header.tsx": [
        "export function Header(count: number): unknown {",
        '  const tip = "第一行\\npane";',
        "  const banner = `还有 ${String(count)} 道题等你答`;",
        '  return <div title="打开面板" aria-label="新通知">{tip}{banner}欢迎老板</div>;',
        "}",
      ].join("\n"),
      "public/board.html":
        '<button data-icon="🔔" title="打开面板">查看窗格</button>\n',
    });

    const result = await checkGlossary(source);
    expect(result.ok).toBe(false);

    const report = formatViolationReport(result.violations);
    expect(report).toContain(
      "docs/guide.md:2:4: 出现词汇表「别说」的词「面板」，请改用「看板」",
    );
    expect(report).toContain(
      "docs/guide.md:2:13: 出现词汇表「别说」的词「pane」，请改用「终端」",
    );
    expect(report).toContain(
      "docs/guide.md:2:21: 出现词汇表「别说」的词「聊天记录」，请改用「对话」",
    );
    expect(report).toContain(
      "docs/guide.md:2:26: 出现词汇表「别说」的词「前端」，请改用「看板」",
    );
    expect(report).toContain(
      "docs/guide.md:2:29: 出现词汇表「别说」的词「GUI」，请改用「看板」",
    );
    expect(report).toContain(
      "docs/guide.md:2:36: 出现词汇表「别说」的词「用户」，请改用「交办人」",
    );
    expect(report).toContain(
      "docs/guide.md:2:40: 出现词汇表「别说」的词「Notification」，请改用「提醒」",
    );
    expect(report).toContain(
      "docs/guide.md:3:10: 出现词汇表「别说」的词「老板」，请改用「交办人」",
    );
    expect(report).toContain(
      "docs/guide.md:3:13: 出现词汇表「别说」的词「通知」，请改用「提醒」",
    );
    expect(report).toContain(
      ".github/ISSUE_TEMPLATE/bug.md:1:11: 出现词汇表「别说」的词「标签页」，请改用「终端」",
    );
    expect(report).toContain(
      ".github/ISSUE_TEMPLATE/ask.yml:2:16: 出现词汇表「别说」的词「用户」，请改用「交办人」",
    );
    expect(report).toContain(
      ".github/ISSUE_TEMPLATE/ask.yml:2:20: 出现词汇表「别说」的词「提问」，请改用「问题」",
    );
    expect(report).toContain(
      "src/board/Header.tsx:2:21: 出现词汇表「别说」的词「pane」，请改用「终端」",
    );
    expect(report).toContain(
      "src/board/Header.tsx:3:39: 出现词汇表「别说」的词「道题」，请改用「问题」",
    );
    expect(report).toContain(
      "src/board/Header.tsx:4:24: 出现词汇表「别说」的词「面板」，请改用「看板」",
    );
    expect(report).toContain(
      "src/board/Header.tsx:4:41: 出现词汇表「别说」的词「通知」，请改用「提醒」",
    );
    expect(report).toContain(
      "src/board/Header.tsx:4:60: 出现词汇表「别说」的词「老板」，请改用「交办人」",
    );
    expect(report).toContain(
      "public/board.html:1:33: 出现词汇表「别说」的词「面板」，请改用「看板」",
    );
    expect(report).toContain(
      "public/board.html:1:38: 出现词汇表「别说」的词「窗格」，请改用「终端」",
    );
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

    const passSource = createMemoryGlossarySource({
      "GLOSSARY.md": glossaryWithContainment,
      "docs/ok.md": [
        "这里有 3 个问题，都在答题卡上集中处理。",
        "遇到拿不准的事直接提问题，不要憋着。",
      ].join("\n"),
    });
    const passResult = await checkGlossary(passSource);
    expect(passResult.ok).toBe(true);
    expect(passResult.violations).toEqual([]);

    const failSource = createMemoryGlossarySource({
      "GLOSSARY.md": glossaryWithContainment,
      "docs/bad.md": [
        "这题还没定。",
        "向他提问问题。",
        "打开对话归档。",
      ].join("\n"),
    });
    const failResult = await checkGlossary(failSource);
    expect(failResult.ok).toBe(false);
    expect(failResult.violations).toEqual([
      {
        file: "docs/bad.md",
        line: 1,
        column: 2,
        message: "出现词汇表「别说」的词「题」，请改用「问题」",
      },
      {
        file: "docs/bad.md",
        line: 2,
        column: 3,
        message: "出现词汇表「别说」的词「提问」，请改用「问题」",
      },
      {
        file: "docs/bad.md",
        line: 3,
        column: 3,
        message: "出现词汇表「别说」的词「对话归档」，请改用「归档」",
      },
    ]);
  });

  it("词汇表自身的 _别说_：行不报，但词汇表释义正文若误用禁用词仍会拦截", async () => {
    const cleanGlossary = createMemoryGlossarySource({
      "GLOSSARY.md": SAMPLE_GLOSSARY,
    });
    const cleanResult = await checkGlossary(cleanGlossary);
    expect(cleanResult.ok).toBe(true);
    expect(cleanResult.violations).toEqual([]);

    const leakyGlossary = createMemoryGlossarySource({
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
    });
    const leakyResult = await checkGlossary(leakyGlossary);
    expect(leakyResult.ok).toBe(false);
    expect(leakyResult.violations).toEqual([
      {
        file: "GLOSSARY.md",
        line: 4,
        column: 2,
        message: "出现词汇表「别说」的词「前端」，请改用「看板」",
      },
    ]);
  });

  it("扫描范围边界：排除 docs/research/、tools/、测试文件与类型声明文件", async () => {
    expect(classifyScanTarget("GLOSSARY.md")).toBe("glossary");
    expect(classifyScanTarget("AGENTS.md")).toBe("markdown");
    expect(classifyScanTarget("docs/decisions.md")).toBe("markdown");
    expect(classifyScanTarget("docs/adr/0001-x.md")).toBe("markdown");
    expect(classifyScanTarget("docs/research/phone-access.md")).toBeNull();
    expect(classifyScanTarget(".github/ISSUE_TEMPLATE/bug.md")).toBe(
      "markdown",
    );
    expect(classifyScanTarget(".github/ISSUE_TEMPLATE/form.yml")).toBe(
      "yaml_template",
    );
    expect(classifyScanTarget(".github/pull_request_template.md")).toBe(
      "markdown",
    );
    expect(classifyScanTarget("src/board/App.tsx")).toBe("code");
    expect(classifyScanTarget("packages/board/index.html")).toBe("html");
    expect(classifyScanTarget("src/board/App.test.tsx")).toBeNull();
    expect(classifyScanTarget("src/types/global.d.ts")).toBeNull();
    expect(classifyScanTarget("tools/check-glossary.ts")).toBeNull();

    const source = createMemoryGlossarySource({
      "GLOSSARY.md": SAMPLE_GLOSSARY,
      "docs/research/survey.md":
        "外部浏览器 Notifications API 会向系统通知中心发通知，用户可在面板关闭。\n",
      "tools/helper.ts": 'export const label = "打开面板给用户发通知";\n',
      "src/board/App.test.tsx": 'const fixture = "聊天记录与窗格";\n',
      "src/board/types.d.ts": 'export type Legacy = "聊天记录";\n',
    });

    const result = await checkGlossary(source);
    expect(result.ok).toBe(true);
    expect(result.checkedFileCount).toBe(1);
    expect(result.violations).toEqual([]);
  });

  it("词汇表自身缺失、格式写错或正式词与别说词冲突时失败", async () => {
    const missing = await checkGlossary(createMemoryGlossarySource({}));
    expect(missing.ok).toBe(false);
    expect(missing.violations[0]?.message).toContain("不存在");

    const malformed = await checkGlossary(
      createMemoryGlossarySource({
        "GLOSSARY.md": [
          "# 词汇表",
          "",
          "_别说_：游离词",
          "",
          "**看板**：",
          "*别说*：星号写法",
          "",
          "**看板**：",
          "_别说_：前端、、面板",
          "",
          "**前端**：",
          "与上面的别说词冲突，且老板重复。",
          "_别说_：面板",
        ].join("\n"),
      }),
    );
    expect(malformed.ok).toBe(false);
    const messages = malformed.violations.map((v) => v.message).join("\n");
    expect(messages).toContain("缺少所属");
    expect(messages).toContain("格式错误");
    expect(messages).toContain("重复定义");
    expect(messages).toContain("空词项");
    expect(messages).toContain("已是正式词");
    expect(messages).toContain("重复出现");
  });
});

describe("外部输入 Zod 校验", () => {
  it("RepoFileListSchema 拒绝空路径、绝对路径、反斜杠与 .. 越界", () => {
    expect(
      RepoFileListSchema.parse(["GLOSSARY.md", "docs/adr/0001-a.md"]),
    ).toEqual(["GLOSSARY.md", "docs/adr/0001-a.md"]);

    expect(() => RepoFileListSchema.parse([""])).toThrow(z.ZodError);
    expect(() => RepoFileListSchema.parse(["/etc/passwd"])).toThrow(z.ZodError);
    expect(() => RepoFileListSchema.parse(["../secret.md"])).toThrow(
      z.ZodError,
    );
    expect(() => RepoFileListSchema.parse(["docs/../secret.md"])).toThrow(
      z.ZodError,
    );
    expect(() => RepoFileListSchema.parse(["docs\\a.md"])).toThrow(z.ZodError);
  });
});
