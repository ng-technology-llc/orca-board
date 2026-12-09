// #221 验收预写：第 4 条「入口名不变」。已经装在各台机器上的替身快照只认入口名：
// 快照完整性检查认的文件（REQUIRED_SNAPSHOT_FILES）、判「这是替身不是真 git / gh」的标记（GIT_WRAPPER_MARKERS、
// GH_WRAPPER_MARKERS，以及 leak-scan 的 GIT_SHIM_MARKERS）里写的文件名，都得还是 tools 根上（或 tools/git-push-hooks/ 里）真有的入口。
// 这几处在哪个文件里由工人定，这里按常量名在 tools/ 与 packages/*/src 的非测试源码里找；纯搬家不改常量名和内容。
// 单元测试不起子进程，直接读文件。
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import { expect, it } from "vitest";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");

const SNAPSHOT_LISTS = ["REQUIRED_SNAPSHOT_FILES"] as const;
const MARKER_LISTS = ["GIT_WRAPPER_MARKERS", "GH_WRAPPER_MARKERS", "GIT_SHIM_MARKERS"] as const;

// 替身装好后快照里的文件、标记里认的名字，至少要有这些（主干现状）。
const EXPECTED_SNAPSHOT_NAMES = ["check-git-push.mjs", "check-outbound-github.mjs", "git-push-hooks/pre-push"] as const;
const EXPECTED_MARKER_NAMES = [
  "check-git-push.mjs",
  "check-git-push.ts",
  "check-outbound-github.mjs",
  "check-outbound-github.ts",
  "git-push-shim.sh",
] as const;

async function sourceFiles(): Promise<string[]> {
  const roots = [join(REPO_ROOT, "tools")];
  for (const pkg of await readdir(join(REPO_ROOT, "packages"))) {
    if (existsSync(join(REPO_ROOT, "packages", pkg, "src"))) roots.push(join(REPO_ROOT, "packages", pkg, "src"));
  }
  const files: string[] = [];
  for (const root of roots) {
    for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith(".ts") || entry.name.endsWith(".test.ts")) continue;
      const full = join(entry.parentPath, entry.name);
      if (!full.split(sep).includes("node_modules")) files.push(full);
    }
  }
  return files;
}

// 找 `const NAME ... = [ "a", "b" ]` 或 `new Set([ ... ])` 里的字符串；每个常量必须恰好定义一处。
async function listedNames(constNames: readonly string[]): Promise<Map<string, string[]>> {
  const found = new Map<string, { file: string; names: string[] }[]>();
  for (const file of await sourceFiles()) {
    const text = await readFile(file, "utf8");
    for (const name of constNames) {
      const re = new RegExp(`\\bconst\\s+${name}\\b[^=]*=\\s*(?:new\\s+Set\\s*\\(\\s*)?\\[([^\\]]*)\\]`, "gu");
      for (const match of text.matchAll(re)) {
        const names = [...(match[1] ?? "").matchAll(/["'`]([^"'`]+)["'`]/gu)].map((m) => m[1] ?? "");
        found.set(name, [...(found.get(name) ?? []), { file, names }]);
      }
    }
  }
  const result = new Map<string, string[]>();
  for (const name of constNames) {
    const hits = found.get(name) ?? [];
    if (hits.length !== 1) {
      throw new Error(`常量 ${name} 应在 tools/ 或 packages/*/src 的非测试源码里恰好定义一处，实际 ${String(hits.length)} 处：${hits.map((h) => h.file).join("、")}`);
    }
    result.set(name, hits[0]?.names ?? []);
  }
  return result;
}

// 快照和标记里的名字对应 tools 根上的哪个入口：.mjs 由同名 .ts 打包而来；带 / 的按 tools/ 下的相对路径；不像文件名的（环境变量名、manifest.json 这种装时生成的）不算。
function entryPathFor(name: string): string | null {
  if (name === "manifest.json") return null;
  if (name.endsWith(".mjs")) return `tools/${name.slice(0, -".mjs".length)}.ts`;
  if (/\.(?:ts|sh)$/u.test(name) || name.includes("/")) return `tools/${name}`;
  return null;
}

function missingEntries(names: readonly string[]): string[] {
  return names
    .map((name) => ({ name, path: entryPathFor(name) }))
    .filter((item): item is { name: string; path: string } => item.path !== null && !existsSync(join(REPO_ROOT, item.path)))
    .map((item) => `${item.name} → ${item.path}`);
}

it("第 4 条：快照完整性检查认的文件都由 tools 根上原名原位的入口生成（入口名不变）", async () => {
  const lists = await listedNames(SNAPSHOT_LISTS);
  const names = [...lists.values()].flat();
  expect(names).toEqual(expect.arrayContaining([...EXPECTED_SNAPSHOT_NAMES]));
  expect(missingEntries(names), "快照认的文件在 tools 根上找不到对应入口").toEqual([]);
});

it("第 4 条：「这是替身不是真 git / gh」的标记认的文件名都还在 tools 根上存在（入口名不变）", async () => {
  const lists = await listedNames(MARKER_LISTS);
  const names = [...lists.values()].flat();
  expect(names).toEqual(expect.arrayContaining([...EXPECTED_MARKER_NAMES]));
  expect(missingEntries(names), "替身标记认的文件在 tools 根上找不到").toEqual([]);
});
