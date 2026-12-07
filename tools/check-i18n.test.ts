import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { expect, it } from "vitest";
import { checkI18n, createDefaultSource, type I18nCheckSource } from "./check-i18n.ts";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function createMemoryI18nSource(
  files: Readonly<Record<string, string>>,
): I18nCheckSource {
  return {
    listTrackedFiles: () => Promise.resolve(Object.keys(files)),
    readTrackedFileText: (filePath) => Promise.resolve(files[filePath] ?? null),
  };
}

const VALID_MULTI_FEATURE_FILES: Readonly<Record<string, string>> = {
  "packages/i18n/zh-CN/common.ts": [
    "export const zhCnCommon = {",
    '  "common.ok": "确定",',
    '  "common.questions": "共 {count} 个问题，来自 {project}",',
    "} as const;",
  ].join("\n"),
  "packages/i18n/zh-CN/errors.ts": [
    "export const zhCnErrors = {",
    '  "errors.message.auth_required": "需要凭证",',
    "} as const;",
  ].join("\n"),
  "packages/i18n/zh-CN/index.ts": [
    'import { zhCnCommon } from "./common.ts";',
    'import { zhCnErrors } from "./errors.ts";',
    "export const zhCnMessages = { ...zhCnCommon, ...zhCnErrors } as const;",
  ].join("\n"),
  "packages/i18n/en/common.ts": [
    'import { defineTranslation } from "../src/types.ts";',
    'import type { zhCnCommon } from "../zh-CN/common.ts";',
    "export const enCommon = defineTranslation<typeof zhCnCommon>()({",
    '  "common.ok": "OK",',
    '  "common.questions": {',
    '    one: "{project} has {count} question",',
    '    other: "{project} has {count} questions",',
    "  },",
    "});",
  ].join("\n"),
  "packages/i18n/en/errors.ts": [
    'import { defineTranslation } from "../src/types.ts";',
    'import type { zhCnErrors } from "../zh-CN/errors.ts";',
    "export const enErrors = defineTranslation<typeof zhCnErrors>()({",
    '  "errors.message.auth_required": "Authentication required",',
    "});",
  ].join("\n"),
  "packages/i18n/en/index.ts": [
    'import { defineTranslation } from "../src/types.ts";',
    'import type { zhCnMessages } from "../zh-CN/index.ts";',
    'import { enCommon } from "./common.ts";',
    'import { enErrors } from "./errors.ts";',
    "export const enMessages = defineTranslation<typeof zhCnMessages>()({ ...enCommon, ...enErrors });",
  ].join("\n"),
  "apps/board/src/App.tsx": [
    'const a = "common.ok";',
    'const b = "common.questions";',
    "export const used = [a, b];",
  ].join("\n"),
  "packages/contract/src/errors.ts": [
    'export const ERROR_KEYS = { auth_required: "errors.message.auth_required" } as const;',
  ].join("\n"),
};

function typecheckVirtualSnippet(snippet: string): readonly string[] {
  const typesPath = resolve(REPO_ROOT, "packages/i18n/src/types.ts");
  const virtualPath = resolve(REPO_ROOT, "packages/i18n/src/__virtual_type_check__.ts");
  const options: ts.CompilerOptions = {
    strict: true,
    noEmit: true,
    rewriteRelativeImportExtensions: true,
    target: ts.ScriptTarget.ES2024,
    module: ts.ModuleKind.NodeNext,
    moduleResolution: ts.ModuleResolutionKind.NodeNext,
    lib: ["lib.es2024.d.ts"],
    types: [],
  };
  const host = ts.createCompilerHost(options);
  const originalGetSourceFile = host.getSourceFile.bind(host);
  host.getSourceFile = (fileName, languageVersion) => {
    if (resolve(fileName) === virtualPath) {
      return ts.createSourceFile(fileName, snippet, languageVersion);
    }
    return originalGetSourceFile(fileName, languageVersion);
  };
  const program = ts.createProgram([typesPath, virtualPath], options, host);
  return ts
    .getPreEmitDiagnostics(program, program.getSourceFile(virtualPath))
    .map((d) => ts.flattenDiagnosticMessageText(d.messageText, " "));
}

it("正常通过：多文件双语词典键对齐、占位符一致、已汇总且全部被产品源码引用", async () => {
  const result = await checkI18n(createMemoryI18nSource(VALID_MULTI_FEATURE_FILES));
  expect(result.ok).toBe(true);
  expect(result.featureFileCount).toBe(2);
  expect(result.keyCount).toBe(3);
  expect(result.scannedSourceFiles).toBe(2);
  expect(result.violations).toEqual([]);
});

it("真实仓库当前词典通过 checkI18n", async () => {
  const result = await checkI18n(createDefaultSource(REPO_ROOT));
  expect(result.ok).toBe(true);
  expect(result.featureFileCount).toBeGreaterThanOrEqual(2);
  expect(result.violations).toEqual([]);
});

it("拦下缺文件、未汇总、漏键、多键、占位符不一致、英文残留中文、空值与未用键", async () => {
  const brokenFiles: Record<string, string> = {
    ...VALID_MULTI_FEATURE_FILES,
    "packages/i18n/zh-CN/extra_only_zh.ts": 'export const zhExtra = { "extra_only_zh.a": "甲" } as const;\n',
    "packages/i18n/en/common.ts": [
      "export const enCommon = {",
      '  "common.ok": "确定",',
      '  "common.questions": "{project} has {total} questions",',
      '  "common.extra": "Extra key",',
      "} as const;",
    ].join("\n"),
    "packages/i18n/zh-CN/errors.ts": [
      "export const zhCnErrors = {",
      '  "errors.message.auth_required": "需要凭证",',
      '  "errors.message.unused_key": "未用文案",',
      '  "errors.message.empty_val": "   ",',
      "} as const;",
    ].join("\n"),
    "packages/i18n/en/errors.ts": [
      "export const enErrors = {",
      '  "errors.message.auth_required": "Auth required",',
      '  "errors.message.empty_val": "Non empty",',
      "} as const;",
    ].join("\n"),
    "packages/i18n/en/index.ts": [
      'import { enCommon } from "./common.ts";',
      "export const enMessages = { ...enCommon } as const;",
    ].join("\n"),
  };

  const result = await checkI18n(createMemoryI18nSource(brokenFiles));
  expect(result.ok).toBe(false);
  const report = result.violations.map((v) => v.message).join("\n");
  expect(report).toContain("缺少与 packages/i18n/zh-CN/extra_only_zh.ts 对应的英文词典文件");
  expect(report).toContain('未导入功能词典 "./errors.ts"');
  expect(report).toContain("含中文字符");
  expect(report).toContain("占位符不一致");
  expect(report).toContain("多出未在中文词典定义的键");
  expect(report).toContain('英文词典缺少键 "errors.message.unused_key"');
  expect(report).toContain("不能为空字符串");
  expect(report).toContain('词典键 "errors.message.unused_key" 未在 apps/ 或 packages/ 产品源码中使用');
});

it("测试文件里的引用不算产品源码使用，未用键照样被拦", async () => {
  const files: Record<string, string> = {
    ...VALID_MULTI_FEATURE_FILES,
    "apps/board/src/App.tsx": 'export const onlyOk = "common.ok";\n',
    "apps/board/src/App.test.tsx": 'export const fakeUse = "common.questions";\n',
  };
  const result = await checkI18n(createMemoryI18nSource(files));
  expect(result.ok).toBe(false);
  expect(result.violations.map((v) => v.message).join("\n")).toContain(
    '词典键 "common.questions" 未在 apps/ 或 packages/ 产品源码中使用',
  );
});

it("类型检查（tsc）拦下英文漏键、多键、少占位符、多占位符以及普通 string 赋给 LocalizedText", () => {
  const validCase = [
    'import { defineTranslation, type LocalizedText } from "./types.ts";',
    'const zh = { "common.ok": "确定", "common.msg": "来自 {project} 共 {count} 条" } as const;',
    "export const en = defineTranslation<typeof zh>()({",
    '  "common.ok": "OK",',
    '  "common.msg": { one: "{count} item in {project}", other: "{count} items in {project}" },',
    "});",
    "export type Check = LocalizedText;",
  ].join("\n");
  expect(typecheckVirtualSnippet(validCase)).toEqual([]);

  const invalidCases: readonly string[] = [
    // 1. 英文漏一条
    'import { defineTranslation } from "./types.ts"; const zh = { "a.x": "一", "a.y": "二" } as const; export const en = defineTranslation<typeof zh>()({ "a.x": "One" });',
    // 2. 英文多一条
    'import { defineTranslation } from "./types.ts"; const zh = { "a.x": "一" } as const; export const en = defineTranslation<typeof zh>()({ "a.x": "One", "a.extra": "Two" });',
    // 3. 英文少占位符
    'import { defineTranslation } from "./types.ts"; const zh = { "a.x": "你好 {name}" } as const; export const en = defineTranslation<typeof zh>()({ "a.x": "Hello" });',
    // 4. 英文多占位符
    'import { defineTranslation } from "./types.ts"; const zh = { "a.x": "你好" } as const; export const en = defineTranslation<typeof zh>()({ "a.x": "Hello {extra}" });',
    // 5. 英文占位符拼错
    'import { defineTranslation } from "./types.ts"; const zh = { "a.x": "你好 {name}" } as const; export const en = defineTranslation<typeof zh>()({ "a.x": "Hello {user}" });',
    // 6. 普通 string 赋给 LocalizedText
    'import type { LocalizedText } from "./types.ts"; export const bad: LocalizedText = "Submit";',
  ];

  for (const snippet of invalidCases) {
    expect(typecheckVirtualSnippet(snippet).length).toBeGreaterThan(0);
  }

  // 占位符不匹配时 tsc 直接展示 __placeholderMismatch（含 expected / actual）
  const mismatchDiags = typecheckVirtualSnippet(
    'import { defineTranslation } from "./types.ts"; const zh = { "a.x": "你好 {name}" } as const; export const en = defineTranslation<typeof zh>()({ "a.x": "Hello {username}" });',
  );
  expect(mismatchDiags.join("\n")).toContain("__placeholderMismatch");
});

it("拦下 packages/i18n/ 下未登记文件或子目录、index.ts 直接声明词条以及 *.spec.* 未登记测试后缀", async () => {
  const result = await checkI18n(
    createMemoryI18nSource({
      ...VALID_MULTI_FEATURE_FILES,
      "packages/i18n/stray.ts": "export const x = 1;\n",
      "packages/i18n/extra/foo.ts": "export const y = 2;\n",
      "packages/i18n/src/never-runs.spec.ts": 'throw new Error("never runs");\n',
      "packages/i18n/zh-CN/index.ts": [
        'import { zhCnCommon } from "./common.ts";',
        'import { zhCnErrors } from "./errors.ts";',
        "export const zhCnMessages = {",
        "  ...zhCnCommon,",
        "  ...zhCnErrors,",
        '  BadKeyInIndex: "直接塞进 index.ts 的词条",',
        "} as const;",
      ].join("\n"),
      "packages/i18n/en/index.ts": [
        'import { enCommon } from "./common.ts";',
        'import { enErrors } from "./errors.ts";',
        'const localSneak = { "common.sneak": "Sneak" } as const;',
        "export const enMessages = { ...enCommon, ...enErrors, ...localSneak } as const;",
      ].join("\n"),
    }),
  );
  expect(result.ok).toBe(false);
  const report = result.violations.map((v) => v.message).join("\n");
  expect(report).toContain("packages/i18n/stray.ts");
  expect(report).toContain("packages/i18n/extra/foo.ts");
  expect(report).toContain("*.test.");
  expect(report).toContain("只允许展开已导入的功能词典模块");
  expect(report).toContain("非功能模块标识符");
});
