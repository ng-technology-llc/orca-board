// #264 验收预写：B2①（对真实仓库跑一遍 ADR 0022 全仓检查的部分，按性质归 e2e）。
import { describe, expect, it } from "vitest";
import { formatHubBoundaryViolations, runHubBoundaryCheck } from "../../hub-boundary/check-hub-boundary.ts";
import { REPO_ROOT } from "../fixtures/check-deps-fixture.ts";

describe("#264 B2① 新文件 + 迁移清单引用它，依赖检查和 ADR 0022 检查全过", () => {
  it("#264 b2①：ADR 0022 检查（check:hub-boundary）在放开新文件后的仓库上全过", async () => {
    const result = await runHubBoundaryCheck(REPO_ROOT);
    expect(formatHubBoundaryViolations(result.violations)).toBe("");
    expect(result.ok).toBe(true);
  });
});
