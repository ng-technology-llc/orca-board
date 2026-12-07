import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { z } from "zod";
import {
  checkGlossary,
  classifyScanTarget,
  createDefaultSource,
  RepoFileListSchema,
} from "./check-glossary.ts";
import { SAMPLE_GLOSSARY, createMemoryGlossarySource } from "./glossary/test-fixture.ts";

const VALID_SAMPLE_FILES: Readonly<Record<string, string>> = {
  "GLOSSARY.md": SAMPLE_GLOSSARY,
  "AGENTS.md": "# 规矩\n\n看板和后台共用一套接口，所有问题由交办人拍板。\n",
  "docs/decisions.md": "1. 界面叫「看板」，不搬旧工具的「~~窗格~~、~~标签页~~」。\n",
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
    'type WireKind = "notification" | "snapshot";',
    "interface BoardProps { readonly transcript: readonly string[]; readonly notificationCount: number; }",
    "export function BoardView(props: BoardProps): unknown {",
    "  const pane = loadPane(props.transcript);",
    "  const summary = `当前共 ${String(props.notificationCount)} 条提醒`;",
    '  return <section className={`pane ${pane}`} data-testid="pane-box" aria-label="对话列表"><h1>交办人看板</h1><p>{summary}</p></section>;',
    "}",
  ].join("\n"),
};

it("正常通过：合规文档、工单模板、HTML 与看板组件源码全部通过", async () => {
  const result = await checkGlossary(createMemoryGlossarySource(VALID_SAMPLE_FILES));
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

it("扫描范围边界：排除 docs/research/、tools/、测试文件与类型声明文件", async () => {
  expect(classifyScanTarget("GLOSSARY.md")).toBe("glossary");
  expect(classifyScanTarget("AGENTS.md")).toBe("markdown");
  expect(classifyScanTarget("docs/decisions.md")).toBe("markdown");
  expect(classifyScanTarget("docs/adr/0001-x.md")).toBe("markdown");
  expect(classifyScanTarget("docs/research/phone-access.md")).toBeNull();
  expect(classifyScanTarget("packages/charters/worker.md")).toBe("markdown");
  expect(classifyScanTarget("packages/charters/roles/planner.yml")).toBe("yaml_template");
  expect(classifyScanTarget("packages/charters/worker.test.md")).toBeNull();
  expect(classifyScanTarget("packages/charters/worker.spec.md")).toBe("markdown");
  expect(classifyScanTarget("packages/contract/src/leak.spec.ts")).toBe("code");
  expect(classifyScanTarget(".github/ISSUE_TEMPLATE/bug.md")).toBe("markdown");
  expect(classifyScanTarget(".github/ISSUE_TEMPLATE/form.yml")).toBe("yaml_template");
  expect(classifyScanTarget(".github/pull_request_template.md")).toBe("markdown");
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

it("词汇表检查覆盖 packages/charters/：含别说词的章程被拦，合规章程通过", async () => {
  const bad = await checkGlossary(
    createMemoryGlossarySource({
      "GLOSSARY.md": SAMPLE_GLOSSARY,
      "packages/charters/worker.md": "# 工人章程\n\n请在面板里给用户发通知，不要翻聊天记录。\n",
    }),
  );
  expect(bad.ok).toBe(false);
  const report = bad.violations.map((v) => v.message).join("\n");
  expect(report).toContain("面板");
  expect(report).toContain("用户");
  expect(report).toContain("通知");
  expect(report).toContain("聊天记录");

  const good = await checkGlossary(
    createMemoryGlossarySource({
      "GLOSSARY.md": SAMPLE_GLOSSARY,
      "packages/charters/worker.md": "# 工人章程\n\n通过看板与交办人对齐，需要时发提醒并读对话。\n",
    }),
  );
  expect(good.ok).toBe(true);
  expect(good.violations).toEqual([]);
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

it("RepoFileListSchema 拒绝空路径、绝对路径、反斜杠与 .. 越界", () => {
  expect(RepoFileListSchema.parse(["GLOSSARY.md", "docs/adr/0001-a.md"])).toEqual([
    "GLOSSARY.md",
    "docs/adr/0001-a.md",
  ]);
  expect(() => RepoFileListSchema.parse([""])).toThrow(z.ZodError);
  expect(() => RepoFileListSchema.parse(["/etc/passwd"])).toThrow(z.ZodError);
  expect(() => RepoFileListSchema.parse(["../secret.md"])).toThrow(z.ZodError);
  expect(() => RepoFileListSchema.parse(["docs/../secret.md"])).toThrow(z.ZodError);
  expect(() => RepoFileListSchema.parse(["docs\\a.md"])).toThrow(z.ZodError);
});
