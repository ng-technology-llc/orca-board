import { expect, it } from "vitest";
import { checkBlockStructureAndNaming } from "./structure-rules.ts";

it("放行紧挨被测文件的普通/验收测试、按功能文件夹命名的测试以及 testing/ 和 hub/sim/ 内测试", () => {
  const pkgViolations = checkBlockStructureAndNaming("packages/contract", [
    "packages/contract/src/index.ts",
    "packages/contract/src/config/port.ts",
    "packages/contract/src/config/port.test.ts",
    "packages/contract/src/config/port.edge.test.ts",
    "packages/contract/src/config/port.acceptance.test.ts",
    "packages/contract/src/config/port.acceptance.e2e.test.ts",
    "packages/contract/src/config/config.integration.test.ts",
    "packages/contract/src/testing/cross-feature.e2e.test.ts",
  ]);
  expect(pkgViolations).toEqual([]);

  const i18nViolations = checkBlockStructureAndNaming("packages/i18n", [
    "packages/i18n/src/index.ts",
    "packages/i18n/src/format.ts",
    "packages/i18n/src/i18n.test.ts",
  ]);
  expect(i18nViolations).toEqual([]);
});

it("拦下无同名被测文件的测试以及 src/ 根与后台分层根上的测试", () => {
  const violations = checkBlockStructureAndNaming("packages/contract", [
    "packages/contract/src/index.ts",
    "packages/contract/src/index.test.ts",
    "packages/contract/src/config/port.ts",
    "packages/contract/src/config/orphan.test.ts",
  ]);
  const byPath = new Map(violations.map((v) => [v.path, v.message]));
  expect(byPath.get("packages/contract/src/index.test.ts")).toContain("testing/");
  expect(byPath.get("packages/contract/src/config/orphan.test.ts")).toContain("orphan.ts");
  expect(byPath.get("packages/contract/src/config/orphan.test.ts")).toContain("config.integration.test.ts");

  const serverRootTest = checkBlockStructureAndNaming("apps/server", [
    "apps/server/src/index.ts",
    "apps/server/src/service/service.test.ts",
    "apps/server/src/service/questions/list.ts",
  ]);
  expect(
    serverRootTest.some(
      (v) => v.path === "apps/server/src/service/service.test.ts" && v.message.includes("testing/"),
    ),
  ).toBe(true);
});
