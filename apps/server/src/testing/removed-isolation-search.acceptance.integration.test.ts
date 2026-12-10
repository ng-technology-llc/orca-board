// #343 验收预写，第 6 条：在 apps/、packages/、tools/、GLOSSARY.md 里搜不到下面这些词。
// 搜法：跟 grep -i 一样逐个文件逐行找子串，不分大小写（ALLOW_…、…AiAccount 这类大小写变体也算命中）。
// 范围：git 跟踪的文件，加上还没提交但没被 .gitignore 忽略的新文件（git ls-files --cached --others --exclude-standard），
// 工作区里已经删掉的跟踪文件不算；不看 node_modules、构建产物这些被忽略的东西。
//
// 例外只有三类，按位置和文件名认（新迁移和它的升级测试现在还没写，照这个规则放就行）：
// 1. 旧迁移（历史，不能改）和本单新加的迁移：放在 apps/server/src/ 下、文件名含 migration（不分大小写）的文件里。
//    旧迁移的 SQL 常量如果现在还写在要删的文件里（比如 isolation_status 那张表的建表语句、已推提交表的建表语句），
//    原样挪进这样命名的文件；#342 留下的「只放旧迁移的文件」名字里不含 migration 的，挪或改名到含 migration 的名字。
// 2. 本单新迁移的升级测试和它的夹具：放在 apps/server/src/ 下、文件名含 upgrade 或 migration 的文件里
//    （本单验收预写的 adapters/sqlite/sqlite-removed-isolation-upgrade.acceptance.integration.test.ts 和
//    它的夹具 sqlite-removed-isolation-upgrade.acceptance-fixture.sql 就靠这一条）。
// 3. 这条搜索测试本身（本文件）。
// 别的验收预写测试要提到这些词时一律按片段拼，不占例外。
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { expect, it } from "vitest";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const SELF = "apps/server/src/testing/removed-isolation-search.acceptance.integration.test.ts";
const SEARCH_ROOTS = ["apps", "packages", "tools", "GLOSSARY.md"] as const;
const FORBIDDEN_WORDS: readonly string[] = [
  "ai-account",
  "aiAccount",
  "ai_account",
  "AI 账号",
  "未隔离",
  "unisolated",
  "Unisolated",
  "isolationMode",
  "isolation_mode",
  "isolation_status",
  "isolation_changed",
  "OWNER_MACHINE_FORBIDDEN_FOR_ROLE",
  "OWNER_ACCOUNT_DEGRADED_REQUIRED",
  "ISOLATION_CHECK_FAILED",
  "allowUnisolated",
  "front-gate/push",
  "front-gate/github",
  "front-gate/research",
];
const LOWERED_WORDS = [...new Set(FORBIDDEN_WORDS.map((word) => word.toLowerCase()))];

interface Hit {
  readonly path: string;
  readonly line: number;
  readonly word: string;
  readonly text: string;
}

function isExempt(relPath: string): boolean {
  if (relPath === SELF) return true;
  if (!relPath.startsWith("apps/server/src/")) return false;
  const name = basename(relPath).toLowerCase();
  return name.includes("migration") || name.includes("upgrade");
}

function listSearchedFiles(): readonly string[] {
  const out = execFileSync(
    "git",
    ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", ...SEARCH_ROOTS],
    { cwd: REPO_ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  return [...new Set(out.split("\0").filter((p) => p.length > 0))].sort();
}

function searchFile(relPath: string): Hit[] {
  const full = join(REPO_ROOT, relPath);
  if (!existsSync(full) || !statSync(full).isFile()) return [];
  const buf = readFileSync(full);
  if (buf.includes(0)) return [];
  const hits: Hit[] = [];
  buf.toString("utf8").split("\n").forEach((rawLine, idx) => {
    const lowered = rawLine.toLowerCase();
    for (const word of LOWERED_WORDS) {
      if (lowered.includes(word)) {
        hits.push({ path: relPath, line: idx + 1, word, text: rawLine.trim().slice(0, 160) });
      }
    }
  });
  return hits;
}

it("criterion 6（自检，守护用）：搜索范围里确实有文件，例外规则只放过迁移、升级测试和本文件", () => {
  const files = listSearchedFiles();
  expect(files).toContain("GLOSSARY.md");
  expect(files).toContain(SELF);
  expect(files.some((p) => p.startsWith("apps/cli/"))).toBe(true);
  expect(files.some((p) => p.startsWith("packages/contract/"))).toBe(true);
  expect(files.some((p) => p.startsWith("tools/"))).toBe(true);
  expect(isExempt(SELF)).toBe(true);
  expect(isExempt("apps/server/src/adapters/sqlite-migrations.ts")).toBe(true);
  expect(isExempt("apps/server/src/adapters/sqlite/sqlite-removed-isolation-upgrade.acceptance.integration.test.ts")).toBe(true);
  expect(isExempt("apps/server/src/adapters/sqlite/sqlite-removed-isolation-upgrade.acceptance-fixture.sql")).toBe(true);
  expect(isExempt("apps/server/src/adapters/config-schema.ts")).toBe(false);
  expect(isExempt("apps/server/src/testing/removed-isolation-api.acceptance.integration.test.ts")).toBe(false);
  expect(isExempt("apps/cli/src/agents/run-command.ts")).toBe(false);
  expect(isExempt("tools/layout/vocabulary.ts")).toBe(false);
  expect(isExempt("packages/contract/src/shared/vocabulary.ts")).toBe(false);
});

it("criterion 6：apps/、packages/、tools/、GLOSSARY.md 里除例外外搜不到这些词（不分大小写）", () => {
  const hits = listSearchedFiles()
    .filter((relPath) => !isExempt(relPath))
    .flatMap((relPath) => searchFile(relPath));
  const files = [...new Set(hits.map((h) => h.path))];
  const detail = hits
    .slice(0, 200)
    .map((h) => `${h.path}:${String(h.line)} [${h.word}] ${h.text}`)
    .join("\n");
  expect(files, `${String(hits.length)} 处命中，${String(files.length)} 个文件；前 200 处：\n${detail}`).toEqual([]);
});
