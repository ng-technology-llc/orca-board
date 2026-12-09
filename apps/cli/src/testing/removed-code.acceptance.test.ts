// #298 验收预写，第 3 条：
// - 命令行源码里只为 AI 单独账号的整个目录、外发参数包里 AI 推送规则那个文件都不存在；
// - packages/outbound-args 下搜不到 FORBIDDEN_WORDS 里的词（不分大小写；GIT_AI_ENV_WHITELIST 这个名字本身不算）；
// - apps/cli/src 下除 run 命令 --allow-unisolated 那几处、testing/data-location.acceptance.test.ts 外，也搜不到这些词（同样不分大小写）。
// 搜法跟 grep -i 一样：逐个文件逐行找子串，不分大小写（GH_…_ALLOWLIST、validate…GitPush、注释里大写开头的写法都算命中），跳过 node_modules。
// 只豁免 GIT_AI_ENV_WHITELIST 这个名字本身：搜之前先把这个名字原样从行里去掉，同一行别处的命中照算。
// 这几个词按片段拼出来，免得本文件（它自己也在 apps/cli/src 下）命中自己。
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const FORBIDDEN_WORDS: readonly string[] = [
  ["ai", "account"].join("-"),
  ["ai", "Account"].join(""),
  ["ai", "account"].join("_"),
  ["AI", "账号"].join(" "),
  ["strict", "allowlist"].join("-"),
];
const KEPT_ENV_WHITELIST_NAME = "GIT_AI_ENV_WHITELIST";
const CLI_SRC = "apps/cli/src";
const CLI_EXEMPT_FILE = "apps/cli/src/testing/data-location.acceptance.test.ts";
const RUN_FLAG_LINE = /allow-unisolated|allowUnisolated|ALLOW_UNISOLATED/u;

interface Hit {
  readonly path: string;
  readonly line: number;
  readonly word: string;
  readonly text: string;
}

function listFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules") continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full));
    else if (entry.isFile()) out.push(full);
  }
  return out;
}

function findWords(
  relDir: string,
  skipLine: (relPath: string, lineText: string) => boolean,
): Hit[] {
  const hits: Hit[] = [];
  for (const file of listFiles(join(REPO_ROOT, relDir))) {
    const relPath = relative(REPO_ROOT, file);
    const lines = readFileSync(file, "utf8").split("\n");
    lines.forEach((rawLine, idx) => {
      if (skipLine(relPath, rawLine)) return;
      const lineText = rawLine.replaceAll(KEPT_ENV_WHITELIST_NAME, "").toLowerCase();
      for (const word of FORBIDDEN_WORDS) {
        if (lineText.includes(word.toLowerCase())) {
          hits.push({ path: relPath, line: idx + 1, word, text: rawLine.trim().slice(0, 160) });
        }
      }
    });
  }
  return hits;
}

function formatHits(hits: readonly Hit[]): string {
  return hits.map((h) => `${h.path}:${String(h.line)} [${h.word}] ${h.text}`).join("\n");
}

it("#298 第 3 条：命令行源码里只为 AI 单独账号的整个目录已不存在", () => {
  const dir = join(REPO_ROOT, CLI_SRC, FORBIDDEN_WORDS[0] ?? "");
  expect(existsSync(dir), `${relative(REPO_ROOT, dir)} 仍存在`).toBe(false);
});

it("#298 第 3 条：packages/outbound-args/src/git/ai-push-policy.ts 已不存在", () => {
  expect(existsSync(join(REPO_ROOT, "packages/outbound-args/src/git/ai-push-policy.ts"))).toBe(false);
});

it("#298 第 3 条：packages/outbound-args 下不分大小写搜不到这几个词（GIT_AI_ENV_WHITELIST 这个名字本身不算）", () => {
  const hits = findWords("packages/outbound-args", () => false);
  expect(hits, formatHits(hits)).toEqual([]);
});

it("#298 第 3 条：apps/cli/src 下除 run 的 --allow-unisolated 那几处与 data-location 验收测试外，不分大小写搜不到这几个词", () => {
  const hits = findWords(
    CLI_SRC,
    (relPath, lineText) => relPath === CLI_EXEMPT_FILE || RUN_FLAG_LINE.test(lineText),
  );
  expect(hits, formatHits(hits)).toEqual([]);
});
