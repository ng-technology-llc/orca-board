import { expect, it } from "vitest";
import { normalizeLineForScan, parseDiffAddedLines } from "../../guard-shared.ts";

it("parseDiffAddedLines 只提取新增行并还原精确行号（含合并提交 diff），跳过删除行", () => {
  const normalDiff = [
    "diff --git a/a.txt b/a.txt",
    "--- a/a.txt",
    "+++ b/a.txt",
    "@@ -3,1 +3,2 @@",
    "-deleted secret",
    "+added line 3",
    "+added line 4",
    "\\ No newline at end of file",
  ].join("\n");
  expect(parseDiffAddedLines(normalDiff, "")).toEqual([
    { location: "文件 a.txt 第 3 行", text: "added line 3" },
    { location: "文件 a.txt 第 4 行", text: "added line 4" },
  ]);

  const combinedDiff = [
    "diff --cc m.txt",
    "--- a/m.txt",
    "+++ b/m.txt",
    "@@@ -1,1 -1,1 +1,2 @@@",
    "--removed from both",
    "++resolved line 1",
    " +from parent 2",
  ].join("\n");
  expect(parseDiffAddedLines(combinedDiff, "提交 12345678，")).toEqual([
    { location: "提交 12345678，文件 m.txt 第 1 行", text: "resolved line 1" },
    { location: "提交 12345678，文件 m.txt 第 2 行", text: "from parent 2" },
  ]);
});

it("normalizeLineForScan 分离句末/包裹标点与中文边界，同时保留域名/邮箱内部点号", () => {
  expect(normalizeLineForScan("请看 my-host.internal.")).toContain(
    "my-host.internal .",
  );
  expect(normalizeLineForScan("这是abc结束")).toBe("这是 abc 结束");
});
