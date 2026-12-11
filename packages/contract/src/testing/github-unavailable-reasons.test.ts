import { expect, it } from "vitest";
import * as contract from "../index.ts";

it("#531 第 10 条：contract 里定了 6 种读 GitHub 失败的原因", () => {
  const expected = ["failed", "gh_not_found", "no_access", "not_logged_in", "not_on_github", "timeout"].join(",");
  const found = Object.values(contract).some(
    (value) => Array.isArray(value) && value.map(String).sort().join(",") === expected,
  );
  expect(found).toBe(true);
});
