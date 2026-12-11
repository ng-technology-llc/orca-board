import { expect, it } from "vitest";
import {
  applyFileMentionSelection,
  buildFileOptionIds,
  extractFileMentionTrigger,
  formatSelectedFilePath,
  splitDisplayFilePath,
} from "./file-mention-match.ts";

it("extracts @ trigger at start or after whitespace and ignores email addresses", () => {
  expect(extractFileMentionTrigger("", 0)).toBeNull();
  expect(extractFileMentionTrigger("@", 1)).toEqual({ start: 0, end: 1, query: "" });
  expect(extractFileMentionTrigger("@comp", 5)).toEqual({ start: 0, end: 5, query: "comp" });
  expect(extractFileMentionTrigger("你好 @comp", 8)).toEqual({ start: 3, end: 8, query: "comp" });
  expect(extractFileMentionTrigger("看看 @comp 再说", 8)).toEqual({ start: 3, end: 8, query: "comp" });
  expect(extractFileMentionTrigger("看看 @comp 再说", 11)).toBeNull();
  expect(extractFileMentionTrigger("line1\n@readme", 13)).toEqual({ start: 6, end: 13, query: "readme" });
  expect(extractFileMentionTrigger("a@b.com", 7)).toBeNull();
  expect(extractFileMentionTrigger("a@", 2)).toBeNull();
  expect(extractFileMentionTrigger("看 @comp ", 8)).toBeNull();
  expect(extractFileMentionTrigger("@comp", 2, 5)).toBeNull();
  expect(extractFileMentionTrigger("/@comp", 6)).toBeNull();
});

it("formats selected absolute path with trailing space and quotes paths containing whitespace", () => {
  expect(formatSelectedFilePath("/work/repo", "src/components/ComposerBox.tsx")).toBe(
    "/work/repo/src/components/ComposerBox.tsx ",
  );
  expect(formatSelectedFilePath("/work/repo/", "README.md")).toBe(
    "/work/repo/README.md ",
  );
  expect(formatSelectedFilePath("/work/repo", "docs/my notes/plan draft.md")).toBe(
    '"/work/repo/docs/my notes/plan draft.md" ',
  );
  expect(formatSelectedFilePath("/my work/repo", "README.md")).toBe(
    '"/my work/repo/README.md" ',
  );
  expect(formatSelectedFilePath("/", "etc/hosts")).toBe("/etc/hosts ");
});

it("replaces only the active @ token and preserves surrounding text and spaces", () => {
  const text = "看看 @comp 再说";
  const trigger = extractFileMentionTrigger(text, 8);
  expect(trigger).not.toBeNull();
  if (trigger === null) return;
  const applied = applyFileMentionSelection(
    text,
    trigger,
    "/work/repo",
    "src/components/ComposerBox.tsx",
  );
  expect(applied.nextText).toBe("看看 /work/repo/src/components/ComposerBox.tsx  再说");
  expect(applied.nextCursor).toBe("看看 /work/repo/src/components/ComposerBox.tsx ".length);
});

it("splits relative paths into dimmed directory prefix and filename", () => {
  expect(splitDisplayFilePath("README.md")).toEqual({
    directoryPrefix: "",
    fileName: "README.md",
  });
  expect(splitDisplayFilePath("src/components/ComposerBox.tsx")).toEqual({
    directoryPrefix: "src/components/",
    fileName: "ComposerBox.tsx",
  });
});

it("builds stable, valid, unique option IDs for file paths including spaces and duplicates", () => {
  const ids = buildFileOptionIds("lb", [
    { path: "docs/my notes/plan draft.md" },
    { path: "src/a.ts" },
    { path: "src/a.ts" },
  ]);
  expect(ids).toHaveLength(3);
  expect(new Set(ids).size).toBe(3);
  for (const id of ids) {
    expect(id).toMatch(/^[A-Za-z0-9_-]+$/u);
  }
});
