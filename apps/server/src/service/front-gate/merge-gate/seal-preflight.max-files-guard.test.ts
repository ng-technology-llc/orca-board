// #283 5a⑮ 守护（#243 判单挪来）：封存预检自己那一层对 maxFiles 传 NaN、Infinity、1.5 时拒绝。
// 4b 已合代码现在就该是绿的；这条守住以后改动不放宽这层校验。
import { describe, expect, it } from "vitest";
import { preflightSealedTests } from "./seal-preflight.ts";

const VALID_TEST_PATH = "apps/server/src/demo/widget.test.ts";
const ALLOWED = ["apps/server/src/demo/widget.ts"];

describe("#283 5a⑮ 守护：封存预检 maxFiles 非整数", () => {
  it("#283 5a⑮ 守护 对照：合法 maxFiles（3）放行同一组路径", () => {
    expect(preflightSealedTests({ testPaths: [VALID_TEST_PATH], allowedPaths: ALLOWED, maxFiles: 3 }).ok).toBe(true);
  });

  it.each([
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["1.5", 1.5],
  ] as const)("#283 5a⑮ 守护 maxFiles = %s → 预检拒绝", (label, maxFiles) => {
    const res = preflightSealedTests({ testPaths: [VALID_TEST_PATH], allowedPaths: ALLOWED, maxFiles });
    expect(res.ok, `maxFiles = ${label}`).toBe(false);
  });
});
