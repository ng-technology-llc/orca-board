// #189 验收预写：第 1 条。受保护的「验收预写的测试」另认 x.acceptance.<种类>.test.<扩展名>，现有两种认法照旧，形似的不误认。
import { expect, it } from "vitest";
import { classifyProtectedPath, isProtectedPath } from "../index.ts";

const ACCEPTANCE_TEST = { kind: "full", category: "acceptance_test" } as const;
const NOT_PROTECTED = { kind: "none" } as const;

const NEW_FORMS = [
  "apps/server/src/front-gate.acceptance.integration.test.ts",
  "apps/cli/src/serve-command.acceptance.e2e.test.ts",
  "apps/board/src/QuestionCard.acceptance.e2e.test.tsx",
] as const;

const EXISTING_FORMS = [
  "apps/server/src/front-gate.acceptance.test.ts",
  "apps/server/acceptance/y.test.ts",
  "apps/cli/src/acceptance/y.test.ts",
] as const;

const LOOKALIKES = [
  "apps/server/src/front-gate.integration.test.ts",
  "apps/server/src/acceptance-notes.md",
  "apps/server/src/front-gate.acceptanceish.test.ts",
] as const;

it.each(NEW_FORMS)("criterion 1: %s is a protected acceptance test (category acceptance_test)", (path) => {
  expect(classifyProtectedPath(path)).toEqual(ACCEPTANCE_TEST);
  expect(isProtectedPath(path)).toBe(true);
});

it.each(EXISTING_FORMS)("criterion 1: %s is still a protected acceptance test (main already green, guards against regression)", (path) => {
  expect(classifyProtectedPath(path)).toEqual(ACCEPTANCE_TEST);
  expect(isProtectedPath(path)).toBe(true);
});

it.each(LOOKALIKES)("criterion 1: %s is not treated as an acceptance test (main already green, guards against regression)", (path) => {
  expect(classifyProtectedPath(path)).toEqual(NOT_PROTECTED);
  expect(isProtectedPath(path)).toBe(false);
});
