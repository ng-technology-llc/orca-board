// #258 C④（对真实仓库跑一遍 ADR 0022 全仓检查的部分，按性质归 e2e）。
import { describe, expect, it } from "vitest";
import { formatHubBoundaryViolations, runHubBoundaryCheck } from "../../hub-boundary/check-hub-boundary.ts";
import { RESERVED_AI_CALLABLE_PROCEDURES } from "../../hub-boundary/contract-policy.ts";
import { REPO_ROOT } from "../fixtures/check-deps-fixture.ts";

describe("#258 C④ 预登记 workGroups.startFastLane", () => {
  it("#258 C④ check:hub-boundary 的检查入口照旧全过", async () => {
    expect(RESERVED_AI_CALLABLE_PROCEDURES).toContain("workGroups.startFastLane");
    const result = await runHubBoundaryCheck(REPO_ROOT);
    expect(formatHubBoundaryViolations(result.violations)).toBe("");
    expect(result.ok).toBe(true);
  });
});
