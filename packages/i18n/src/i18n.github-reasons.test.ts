import { expect, it } from "vitest";
import { enMessages, zhCnMessages } from "./index.ts";

const GITHUB_UNAVAILABLE_REASONS = [
  "gh_not_found",
  "not_logged_in",
  "no_access",
  "not_on_github",
  "timeout",
  "failed",
] as const;

function messageFor(dict: Readonly<Record<string, unknown>>, reason: string): unknown[] {
  return Object.entries(dict)
    .filter(([key]) => key.toLowerCase().includes("github") && key.endsWith(`.${reason}`))
    .map(([, value]) => value);
}

it.each(GITHUB_UNAVAILABLE_REASONS)("#531 第 10 条：原因 %s 在 zh-CN 和 en 两份词典里都有给人看的话", (reason) => {
  for (const dict of [zhCnMessages, enMessages] as const) {
    const values = messageFor(dict, reason);
    expect(values).toHaveLength(1);
    const value = values[0];
    expect(typeof value === "string" ? value.trim().length : 0).toBeGreaterThan(0);
  }
});
