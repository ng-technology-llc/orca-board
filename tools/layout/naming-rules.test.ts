import { expect, it } from "vitest";
import { checkFileName, checkSubDirName } from "./naming-rules.ts";

it("放行小写连字符与正式业务用语（含看板 PascalCase .tsx 组件及测试）", () => {
  const allowed: readonly [string, string][] = [
    ["packages/contract/src/config/bug-regression.ts", "packages/contract"],
    ["packages/contract/src/config/bug-regression.test.ts", "packages/contract"],
    ["packages/contract/src/config/auditor.ts", "packages/contract"],
    ["packages/contract/src/config/audit-log.ts", "packages/contract"],
    ["packages/contract/src/config/verifier.test.ts", "packages/contract"],
    ["packages/contract/src/config/common.ts", "packages/contract"],
    ["packages/contract/src/config/segment-scanner.ts", "packages/contract"],
    ["packages/contract/src/config/port.acceptance.test.ts", "packages/contract"],
    ["packages/contract/src/config/port.acceptance.e2e.test.ts", "packages/contract"],
    ["apps/board/src/questions/QuestionCard.tsx", "apps/board"],
    ["apps/board/src/questions/QuestionCard.empty-state.test.tsx", "apps/board"],
  ];
  for (const [filePath, block] of allowed) {
    expect(checkFileName(filePath, block).violations, filePath).toEqual([]);
  }
});

const DISALLOWED_NAME_CASES: readonly {
  readonly path: string;
  readonly block: string;
  readonly expectedNewName: string;
  readonly expectForbiddenSuffix: boolean;
}[] = [
  { path: "packages/contract/src/config/PortConfig.ts", block: "packages/contract", expectedNewName: "port-config.ts", expectForbiddenSuffix: false },
  { path: "packages/contract/src/config/port_config.ts", block: "packages/contract", expectedNewName: "port-config.ts", expectForbiddenSuffix: false },
  { path: "packages/contract/src/paths/segment3-layout.ts", block: "packages/contract", expectedNewName: "layout.ts", expectForbiddenSuffix: false },
  { path: "packages/contract/src/paths/phase2-init.ts", block: "packages/contract", expectedNewName: "init.ts", expectForbiddenSuffix: false },
  { path: "packages/contract/src/paths/rereview-check.ts", block: "packages/contract", expectedNewName: "check.ts", expectForbiddenSuffix: false },
  { path: "packages/contract/src/config/foo-utils.ts", block: "packages/contract", expectedNewName: "foo.ts", expectForbiddenSuffix: false },
  { path: "packages/contract/src/config/bar-helpers.ts", block: "packages/contract", expectedNewName: "bar.ts", expectForbiddenSuffix: false },
  { path: "packages/contract/src/config/port-regressions.test.ts", block: "packages/contract", expectedNewName: "port.test.ts", expectForbiddenSuffix: true },
  { path: "packages/contract/src/config/port-review.test.ts", block: "packages/contract", expectedNewName: "port.test.ts", expectForbiddenSuffix: true },
  { path: "packages/contract/src/config/port-audit.e2e.test.ts", block: "packages/contract", expectedNewName: "port.e2e.test.ts", expectForbiddenSuffix: true },
  { path: "packages/contract/src/config/port-repro.integration.test.ts", block: "packages/contract", expectedNewName: "port.integration.test.ts", expectForbiddenSuffix: true },
  { path: "packages/contract/src/config/port-fixes.test.ts", block: "packages/contract", expectedNewName: "port.test.ts", expectForbiddenSuffix: true },
];

it("拦下非看板大写开头、下划线、批次号与轮次后缀并给出具体新名字", () => {
  for (const item of DISALLOWED_NAME_CASES) {
    const outcome = checkFileName(item.path, item.block);
    expect(outcome.violations.length, item.path).toBeGreaterThan(0);
    expect(outcome.hasForbiddenTestSuffix, item.path).toBe(item.expectForbiddenSuffix);
    const combined = outcome.violations.map((v) => v.message).join("\n");
    expect(combined, item.path).toContain(item.expectedNewName);
  }
});

it("拦下子目录命名中的大写、批次号和模糊词", () => {
  expect(checkSubDirName("packages/contract/src/config/sub-dir", "sub-dir")).toBeNull();
  expect(checkSubDirName("packages/contract/src/config/SubDir", "SubDir")?.message).toContain(
    "sub-dir",
  );
  expect(checkSubDirName("packages/contract/src/config/seg4-extra", "seg4-extra")?.message).toContain(
    "extra",
  );
  expect(checkSubDirName("packages/contract/src/config/misc", "misc")?.message).toContain("misc");
});
