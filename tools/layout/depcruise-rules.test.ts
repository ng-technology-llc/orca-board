import { expect, it } from "vitest";
import {
  TEST_DIR_PATH_PATTERN,
  buildSharedBoundaryRules,
} from "./depcruise-rules.ts";

it("为已打开块生成根锚定的 shared 边界规则（含包、后台三层与 tools）", () => {
  const rules = buildSharedBoundaryRules([
    "packages/contract",
    "apps/server",
    "tools",
  ]);
  expect(rules).toHaveLength(4);
  for (const rule of rules) {
    expect(rule.severity).toBe("error");
    expect(typeof rule.from.path === "string" && rule.from.path.startsWith("^")).toBe(true);
    expect("to" in rule && typeof rule.to.path === "string" && rule.to.path.startsWith("^")).toBe(
      true,
    );
  }
});

it("TEST_DIR_PATH_PATTERN 精确匹配 testing/ 与 hub/sim/，不误伤普通目录", () => {
  const re = new RegExp(TEST_DIR_PATH_PATTERN, "u");
  expect(re.test("packages/contract/src/testing/fake.ts")).toBe(true);
  expect(re.test("tools/testing/helper.ts")).toBe(true);
  expect(re.test("apps/server/src/service/hub/sim/sim-clock.ts")).toBe(true);
  expect(re.test("packages/contract/src/config/port.ts")).toBe(false);
  expect(re.test("apps/server/src/service/hub/hub-service.ts")).toBe(false);
});
