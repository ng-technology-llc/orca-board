// 验收测试：#542（#427-2）第 3 条——词典侧：errors.github.* 只有共用 6 种失败原因各一条，没有 CI 另起的第二套。
import { expect, it } from "vitest";
import { enMessages, zhCnMessages } from "./index.ts";

const SHARED_REASONS = ["failed", "gh_not_found", "no_access", "not_logged_in", "not_on_github", "timeout"] as const;

it("#542 第 3 条 zh-CN 和 en 词典里 errors.github.* 的键正好是共用 6 种原因", () => {
  for (const dict of [zhCnMessages, enMessages] as const) {
    const keys = Object.keys(dict).filter((key) => key.startsWith("errors.github."));
    expect(keys.sort()).toEqual(SHARED_REASONS.map((r) => `errors.github.${r}`));
  }
});
