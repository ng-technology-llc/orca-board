import { expect, it } from "vitest";
import { checkDecisions } from "./decisions-format.ts";

function buildBase(upTo: number): string {
  const lines = ["# 已定的事", ""];
  for (let n = 1; n <= upTo; n += 1) {
    lines.push(`${String(n)}. 2026-12-06：第 ${String(n)} 条旧决定。`);
  }
  return `${lines.join("\n")}\n`;
}

const BASE_65 = buildBase(65);

it("拒绝非法日历日期（如 2026-02-30）并报规则 1", () => {
  const head = `${BASE_65}66. 2026-02-30［交办人打字｜不取代］：非法日期。\n`;
  const violations = checkDecisions({ base: BASE_65, head });
  expect(violations.some((v) => v.entry === 66 && v.rule === 1)).toBe(true);
});

it("拒绝取代关系中重复目标编号（取代第 12、12 条）并报规则 1", () => {
  const head = `${BASE_65}66. 2026-12-09［交办人打字｜取代第 12、12 条］：重复目标。\n`;
  const violations = checkDecisions({ base: BASE_65, head });
  expect(violations.some((v) => v.entry === 66 && v.rule === 1)).toBe(true);
});

it("拒绝带前导零的条目编号并报规则 1", () => {
  const head = `${BASE_65}066. 2026-12-09［交办人打字｜不取代］：前导零。\n`;
  const violations = checkDecisions({ base: BASE_65, head });
  expect(violations.some((v) => v.entry === 66 && v.rule === 1)).toBe(true);
});

it("拒绝新加标注段不以「已被第 K 条改写」结尾并报规则 4", () => {
  const modified = BASE_65.replace(
    "12. 2026-12-06：第 12 条旧决定。",
    "12. （已被第 66 条改写为新口径）2026-12-06：第 12 条旧决定。",
  );
  const head = `${modified}66. 2026-12-09［交办人打字｜取代第 12 条］：新决定。\n`;
  const violations = checkDecisions({ base: BASE_65, head });
  expect(violations.some((v) => v.entry === 12 && v.rule === 4)).toBe(true);
});

it("支持 CRLF 换行并正常校验", () => {
  const crlfBase = BASE_65.replace(/\n/gu, "\r\n");
  const crlfHead = `${crlfBase}66. 2026-12-09［同意推荐｜不取代］：合法新条。\r\n`;
  expect(checkDecisions({ base: crlfBase, head: crlfHead })).toEqual([]);
});

it("旧条目正文开头的非改写括号不算标注，改写其内容仍被规则 4 拦下", () => {
  const withParen = BASE_65.replace(
    "10. 2026-12-06：第 10 条旧决定。",
    "10. （补充说明）2026-12-06：第 10 条旧决定。",
  );
  const edited = withParen.replace("（补充说明）", "（改过的说明）");
  const violations = checkDecisions({ base: withParen, head: edited });
  expect(violations.some((v) => v.entry === 10 && v.rule === 4)).toBe(true);
});
