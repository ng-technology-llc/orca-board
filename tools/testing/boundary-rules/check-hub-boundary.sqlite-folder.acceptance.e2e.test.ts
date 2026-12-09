// #240 验收预写：B①（对真实仓库跑一遍 ADR 0022 全仓检查的部分，按性质归 e2e）。
import { describe, expect, it } from "vitest";
import { formatHubBoundaryViolations, runHubBoundaryCheck } from "../../hub-boundary/check-hub-boundary.ts";
import { REPO_ROOT } from "../fixtures/check-deps-fixture.ts";

describe("#240 B① adapters/sqlite/ 下引 node:sqlite 的 sqlite-*.ts 三项检查全过", () => {
  it("#240 B①：ADR 0022 检查（check:hub-boundary）在放开文件夹后的仓库上全过", async () => {
    const result = await runHubBoundaryCheck(REPO_ROOT);
    expect(formatHubBoundaryViolations(result.violations)).toBe("");
    expect(result.ok).toBe(true);
  });
});
