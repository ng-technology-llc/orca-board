// #432 验收标准 2（代码里没有这一页）、3（不留没人用的）、4（只给集中答页用的测试和夹具删了），扫仓库文件判。
// 放在后台这边：要读文件，看板目录不许引 Node 内置模块。
// 名单都是开工前（主干 aa49a0d）从代码里列的：只列确实只给集中答页和三个入口（顶栏 / 左栏头的待回答按钮、
// 列表上方的待答条、对话页锁定提示里的「去答」按钮）用的；对话页还在用的（卡片本身、答失败提示、列表出错时的「刷新」）不列。
// 「仓库里搜不到」查的是 apps/ 和 packages/ 下的非测试文件（源码、样式、词典）；测试文件里会按 data-testid 提到
// 同名的入口（比如本单的验收测试要断言它们不在了），不算。
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { expect, it } from "vitest";

const REPO = resolve(import.meta.dirname, "../../..");
const BOARD_SRC = join(REPO, "apps/board/src");
const SKIP_DIRS: ReadonlySet<string> = new Set(["node_modules", "dist", "coverage", ".git"]);

function listFiles(dir: string, accept: (path: string) => boolean): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) out.push(...listFiles(full, accept));
    } else if (accept(full)) {
      out.push(full);
    }
  }
  return out.sort();
}

function isTestFile(path: string): boolean {
  return /\.test\.(?:ts|tsx)$/u.test(path) || path.includes("test-fixture");
}

function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

interface Hit {
  readonly file: string;
  readonly line: number;
  readonly text: string;
}

function findHits(files: readonly string[], pattern: RegExp): Hit[] {
  const hits: Hit[] = [];
  for (const file of files) {
    readFileSync(file, "utf8").split("\n").forEach((text, index) => {
      if (pattern.test(text)) hits.push({ file: relative(REPO, file), line: index + 1, text: text.trim().slice(0, 140) });
    });
  }
  return hits;
}

const SHIPPED_FILES = [join(REPO, "apps"), join(REPO, "packages")]
  .flatMap((dir) => listFiles(dir, (path) => /\.(?:ts|tsx|css|html)$/u.test(path) && !isTestFile(path)));
const BOARD_FILES = listFiles(BOARD_SRC, (path) => /\.(?:ts|tsx)$/u.test(path));
const BOARD_SHIPPED_FILES = BOARD_FILES.filter((path) => !isTestFile(path));

/** 开工前只给集中答页和三个入口用的样式类名（className 里用、.css 里写的）。 */
const INBOX_ONLY_CLASSES: readonly string[] = [
  "nav-questions-button", "nav-questions-button--pending", "nav-questions-badge",
  "pending-questions-bar", "pending-questions-bar-text",
  "question-inbox-view", "question-inbox-header", "question-inbox-title-group", "question-inbox-scroll",
  "question-empty-state", "question-groups-stack", "question-group", "question-group-header", "question-group-title",
  "question-cards-list", "project-count",
  // 卡片上只有集中答页才会触发的两样：按 AI 高亮（集中答页带着 AI 打开时）和卡底「看对话」按钮（对话页不传这个回调）。
  "question-card--focused", "question-open-agent-button",
];

/** 开工前只给集中答页和三个入口用的词典条目（中英两份词典 packages/i18n/{zh-CN,en}/questions.ts）。 */
const INBOX_ONLY_KEYS: readonly string[] = [
  "questions.nav_button", "questions.nav_count", "questions.nav_button_aria", "questions.go_answer_button",
  "questions.banner_pending_summary", "questions.view_title", "questions.refreshing_button", "questions.loading",
  "questions.empty_title", "questions.empty_body", "questions.project_unassigned", "questions.project_title",
  "questions.project_count", "questions.open_conversation_button",
];

/** 只给集中答页用的测试和夹具（开工前逐个看过：都经顶栏待回答按钮进集中答页，只测那一页上的东西）。 */
const INBOX_ONLY_TEST_FILES: readonly string[] = [
  "apps/server/src/board-question-inbox-style.card-head.e2e.test.ts",
  "apps/server/src/board-question-inbox-style.errors.e2e.test.ts",
  "apps/server/src/board-question-inbox-style.options.e2e.test.ts",
  "apps/server/src/board-question-inbox-style.reading-column.e2e.test.ts",
  "apps/server/src/board-question-inbox-style-test-fixture.ts",
  "apps/server/src/board-question-inbox-style-measure-test-fixture.ts",
  "apps/server/src/board-question-card-narrow-head.e2e.test.ts",
];

function selectionKinds(): string[] {
  const kinds: string[] = [];
  for (const file of BOARD_SHIPPED_FILES) {
    const source = readFileSync(file, "utf8");
    const start = source.search(/\btype\s+BoardSelection\s*=/u);
    if (start === -1) continue;
    const end = source.indexOf(";\n", start);
    const union = source.slice(start, end === -1 ? undefined : end);
    for (const match of union.matchAll(/kind\s*:\s*["'`]([^"'`]+)["'`]/gu)) kinds.push(match[1] ?? "");
  }
  return kinds;
}

it("#432 验收标准 2（页面打不开）：apps/board/src 下不再有集中答页的组件（QuestionInboxView 及其文件）", () => {
  expect(existsSync(join(BOARD_SRC, "questions/QuestionInboxView.tsx")), "集中答页组件文件还在").toBe(false);
  expect(findHits(BOARD_FILES, /QuestionInbox/u), "apps/board/src 下还提到集中答页组件").toEqual([]);
});

it("#432 验收标准 2（页面打不开）：看板选中状态里不再有「问题页」这一类", () => {
  const usesQuestionsKind = /kind\s*(?:===|!==|==|!=|:)\s*["'`]questions["'`]/u;
  expect(findHits(BOARD_FILES, usesQuestionsKind), "apps/board/src 下还在用选中类别 \"questions\"").toEqual([]);
  expect(selectionKinds().filter((kind) => /question|inbox/iu.test(kind)), "BoardSelection 里还有问题页那一类").toEqual([]);
});

it("#432 验收标准 3（不留没人用的）：删掉的入口和集中答页用的样式类名，源码和样式表里都搜不到", () => {
  const leftovers = INBOX_ONLY_CLASSES.flatMap((className) =>
    findHits(SHIPPED_FILES, new RegExp(`(?<![\\w-])${escapeRe(className)}(?![\\w-])`, "u")).map((hit) => ({ className, ...hit })),
  );
  expect(leftovers, "只给集中答页和三个入口用的样式类名还在").toEqual([]);
});

it("#432 验收标准 3（不留没人用的）：删掉的入口和集中答页用的词典条目，词典和源码里都搜不到", () => {
  const leftovers = INBOX_ONLY_KEYS.flatMap((key) =>
    findHits(SHIPPED_FILES, new RegExp(`${escapeRe(key)}(?![\\w.])`, "u")).map((hit) => ({ key, ...hit })),
  );
  expect(leftovers, "只给集中答页和三个入口用的词典条目还在").toEqual([]);
});

it("#432 验收标准 3（不留没人用的）：中英两份词典条目一一对应", () => {
  const keysOf = (locale: string): string[] =>
    listFiles(join(REPO, "packages/i18n", locale), (path) => path.endsWith(".ts") && !path.endsWith("index.ts"))
      .flatMap((file) => [...readFileSync(file, "utf8").matchAll(/^\s*"([\w.]+)":/gmu)].map((m) => m[1] ?? ""))
      .sort();
  const zh = keysOf("zh-CN");
  const en = keysOf("en");
  expect(zh.length, "中文词典读到了条目").toBeGreaterThan(0);
  expect(zh.filter((key) => !en.includes(key)), "中文有、英文没有的条目").toEqual([]);
  expect(en.filter((key) => !zh.includes(key)), "英文有、中文没有的条目").toEqual([]);
});

it("#432 验收标准 4（测试）：只给集中答页用的测试和夹具都删了，也没有别的文件还引用它们", () => {
  expect(INBOX_ONLY_TEST_FILES.filter((path) => existsSync(join(REPO, path))), "只给集中答页用的测试和夹具还在").toEqual([]);
  const sameFamily = listFiles(join(REPO, "apps"), (path) => /board-question-inbox-style/u.test(path)).map((path) => relative(REPO, path));
  expect(sameFamily, "还有 board-question-inbox-style* 文件").toEqual([]);
  const allFiles = [join(REPO, "apps"), join(REPO, "packages"), join(REPO, "tools")]
    .flatMap((dir) => listFiles(dir, (path) => /\.(?:ts|tsx)$/u.test(path)));
  const importers = findHits(allFiles, /["'`][^"'`]*(?:board-question-inbox-style|board-question-card-narrow-head)[^"'`]*["'`]/u)
    .filter((hit) => !hit.file.endsWith("board-question-inbox-removed.test.ts"));
  expect(importers, "还有文件引用只给集中答页用的测试夹具").toEqual([]);
});
