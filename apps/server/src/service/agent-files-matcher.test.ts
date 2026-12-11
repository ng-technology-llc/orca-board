import { expect, it } from "vitest";
import { indexRepoFiles, matchIndexedRepoFiles } from "./agent-files-matcher.ts";

it("orders empty query with non-hidden shallow shorter paths before dot-paths", () => {
  const indexed = indexRepoFiles([
    ".gitignore",
    ".github/workflows/ci.yml",
    "src/a/b.ts",
    "src/a.ts",
    "README.md",
    "AGENTS.md",
    "package.json",
  ]);
  const all = matchIndexedRepoFiles(indexed, "", 20);
  expect(all.truncated).toBe(false);
  expect(all.files.map((f) => f.path)).toEqual([
    "AGENTS.md",
    "README.md",
    "package.json",
    "src/a.ts",
    "src/a/b.ts",
    ".gitignore",
    ".github/workflows/ci.yml",
  ]);

  const capped = matchIndexedRepoFiles(indexed, "   ", 3);
  expect(capped.truncated).toBe(true);
  expect(capped.files.map((f) => f.path)).toEqual(["AGENTS.md", "README.md", "package.json"]);
});

it("ranks filename prefix > filename substring > path substring > subsequence, shorter first within tier", () => {
  const indexed = indexRepoFiles([
    "a/c/o/m/p/file.ts",
    "src/comp/index.ts",
    "x/my-comp-box.ts",
    "deep/nested/comp-panel.tsx",
    "comp.ts",
    "unrelated.txt",
  ]);
  const res = matchIndexedRepoFiles(indexed, "CoMp", 20);
  expect(res.truncated).toBe(false);
  expect(res.files.map((f) => f.path)).toEqual([
    "comp.ts",
    "deep/nested/comp-panel.tsx",
    "x/my-comp-box.ts",
    "src/comp/index.ts",
    "a/c/o/m/p/file.ts",
  ]);
});

it("requires ordered subsequence match and accurately reports truncation across buckets", () => {
  const indexed = indexRepoFiles([
    "composer.css",
    "alpha-1.ts",
    "alpha-2.ts",
    "alpha-3.ts",
  ]);
  expect(matchIndexedRepoFiles(indexed, "cmpsr", 10).files.map((f) => f.path)).toEqual([
    "composer.css",
  ]);
  expect(matchIndexedRepoFiles(indexed, "rspmc", 10).files).toEqual([]);

  const cut = matchIndexedRepoFiles(indexed, "alpha", 2);
  expect(cut.truncated).toBe(true);
  expect(cut.files.map((f) => f.path)).toEqual(["alpha-1.ts", "alpha-2.ts"]);

  const exact = matchIndexedRepoFiles(indexed, "alpha", 3);
  expect(exact.truncated).toBe(false);
  expect(exact.files).toHaveLength(3);
});
