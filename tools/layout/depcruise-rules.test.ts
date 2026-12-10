import { expect, it } from "vitest";
import {
  HOST_RUNTIME_CAPABILITY_RULE,
  TEST_DIR_PATH_PATTERN,
  buildSharedBoundaryRules,
} from "./depcruise-rules.ts";

it("HOST_RUNTIME_CAPABILITY_RULE 覆盖整个 packages/host-runtime 且不对 .test.ts 开豁免", () => {
  expect(HOST_RUNTIME_CAPABILITY_RULE.from.path).toBe("^packages/host-runtime/");
  expect(HOST_RUNTIME_CAPABILITY_RULE.from.pathNot).toBeUndefined();
});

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

it("TEST_DIR_PATH_PATTERN 精确匹配 testing/，不误伤普通目录", () => {
  const re = new RegExp(TEST_DIR_PATH_PATTERN, "u");
  expect(re.test("packages/contract/src/testing/fake.ts")).toBe(true);
  expect(re.test("tools/testing/helper.ts")).toBe(true);
  expect(re.test("packages/contract/src/config/port.ts")).toBe(false);
});
