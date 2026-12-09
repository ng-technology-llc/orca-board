// #229 验收预写：第 4 条（依赖注入用例）。看板、命令工具的 ADR 0022 注入用例要写在搬家后的新路径上：
// 用例写进临时仓库的看板、命令工具文件都是真仓库里现有的文件；用例里的相对引用都指向本用例写进的文件（指不到就成了「找不到模块」，
// 规则不会因为原来那条理由命中）。「每个用例命中原来那条规则」由现有的 check-hub-boundary.deps.integration.test.ts 逐条断言。
import { existsSync } from "node:fs";
import { join, posix, resolve } from "node:path";
import { expect, it } from "vitest";
import {
  DISPATCH_AND_EXIT_CASES,
  HUB_CLI_BOARD_AND_FRONT_GATE_CASES,
  PRIMITIVE_AND_STORAGE_CASES,
  type DepInjectionCase,
} from "./dep-injection-cases.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const APP_PREFIXES = ["apps/board/", "apps/cli/"] as const;
// 主干上写到看板、命令工具文件的 5 条用例（搬家只改路径，不增不减）。
const ORIGINAL_APP_RULES = [
  "hub-boundary-board-no-internal-index-import",
  "hub-boundary-board-owner-send-allowlist",
  "hub-boundary-cli-no-internal-index-import",
  "hub-boundary-cli-no-practice-import",
  "hub-boundary-cli-run-exit-allowlist",
] as const;
const RELATIVE_SPECIFIER_RE = /(?:\bfrom\s*|\bimport\s*\(\s*)["'](\.{1,2}\/[^"']+)["']/gu;

function isAppPath(relPath: string): boolean {
  return APP_PREFIXES.some((prefix) => relPath.startsWith(prefix));
}

const APP_CASES: readonly DepInjectionCase[] = [
  ...PRIMITIVE_AND_STORAGE_CASES,
  ...DISPATCH_AND_EXIT_CASES,
  ...HUB_CLI_BOARD_AND_FRONT_GATE_CASES,
].filter((item) => Object.keys(item.files).some(isAppPath));

function unresolvedRelativeImports(item: DepInjectionCase): string[] {
  const written = new Set(Object.keys(item.files));
  return Object.entries(item.files).flatMap(([relPath, text]) =>
    [...text.matchAll(RELATIVE_SPECIFIER_RE)]
      .map((match) => match[1] ?? "")
      .filter((specifier) => !written.has(posix.normalize(posix.join(posix.dirname(relPath), specifier))))
      .map((specifier) => `${relPath} 引 "${specifier}"`),
  );
}

it("第 4 条：写到看板、命令工具文件的注入用例还是主干上那 5 条（搬家不增不减）", () => {
  expect(APP_CASES.map((item) => item.rule).sort()).toEqual([...ORIGINAL_APP_RULES]);
});

it.each(APP_CASES.map((item) => ({ rule: item.rule, item })))(
  "第 4 条：用例 $rule 写的是搬家后的真路径，相对引用都指得到",
  ({ item }) => {
    const missing = Object.keys(item.files).filter((relPath) => isAppPath(relPath) && !existsSync(join(REPO_ROOT, relPath)));
    expect(missing, "这些路径在真仓库里不存在（还是搬家前的旧路径？）").toEqual([]);
    expect(unresolvedRelativeImports(item), "这些相对引用指不到本用例写进的文件，会变成找不到模块").toEqual([]);
  },
);
