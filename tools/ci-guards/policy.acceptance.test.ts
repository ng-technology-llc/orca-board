// #189 验收预写：第 1 条。CI 防改松守卫：普通 PR 改 x.acceptance.e2e.test.ts（及 integration 种类）跟改 x.acceptance.test.ts 一样被拦。
import { expect, it } from "vitest";
import { evaluatePrPolicy, type ChangedFileEntry, type LinkedIssueRecord } from "./policy.ts";

const NORMAL_ISSUE: LinkedIssueRecord = {
  kind: "issue",
  number: 501,
  state: "open",
  title: "feature work",
  labels: ["ready-for-agent"],
};

const EXISTING_ACCEPTANCE = "apps/server/src/front-gate.acceptance.test.ts";

function evaluateNormalPr(paths: readonly string[]): ReturnType<typeof evaluatePrPolicy> {
  const changedFiles: ChangedFileEntry[] = paths.map((path) => ({ path, status: "modified" }));
  return evaluatePrPolicy({ linkedIssues: [NORMAL_ISSUE], changedFiles, packageJsonDiffs: new Map(), prMerged: false });
}

function protectedViolationFor(path: string): { readonly code: string; readonly path: string | undefined; readonly message: string } | undefined {
  const result = evaluateNormalPr([path]);
  expect(result.mode).toBe("normal");
  const violation = result.violations.find((v) => v.path === path);
  return violation === undefined ? undefined : { code: violation.code, path: violation.path, message: violation.message };
}

it("criterion 1: a normal PR touching x.acceptance.test.ts is blocked as a protected file (main already green, guards against regression)", () => {
  expect(protectedViolationFor(EXISTING_ACCEPTANCE)?.code).toBe("protected_file_modified");
});

it.each([
  "apps/cli/src/serve-command.acceptance.e2e.test.ts",
  "apps/server/src/front-gate.acceptance.integration.test.ts",
  "apps/board/src/QuestionCard.acceptance.e2e.test.tsx",
])("criterion 1: a normal PR touching %s is blocked exactly like x.acceptance.test.ts (protected_file_modified, same category)", (path) => {
  const baseline = protectedViolationFor(EXISTING_ACCEPTANCE);
  const violation = protectedViolationFor(path);
  expect(violation?.code).toBe("protected_file_modified");
  expect(violation?.message).toBe(baseline?.message.replaceAll(EXISTING_ACCEPTANCE, path));
  expect(evaluateNormalPr([path]).ok).toBe(false);
});

it("criterion 1: a normal PR touching only x.integration.test.ts / acceptance-notes.md / x.acceptanceish.test.ts is not blocked (main already green, guards against regression)", () => {
  const result = evaluateNormalPr([
    "apps/server/src/front-gate.integration.test.ts",
    "apps/server/src/acceptance-notes.md",
    "apps/server/src/front-gate.acceptanceish.test.ts",
  ]);
  expect(result.violations).toEqual([]);
  expect(result.ok).toBe(true);
});
