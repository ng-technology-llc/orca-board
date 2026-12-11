import { ISSUE_GROUP_KEYS } from "@orca-board/contract";
import { expect, it } from "vitest";
import {
  formatIssueGroupCount,
  formatIssueGroupLabel,
  formatIssueNumber,
} from "./issues-labels.ts";

it("maps all five issue group keys to distinct labels in zh-CN and en", () => {
  const zhLabels = ISSUE_GROUP_KEYS.map((key) => formatIssueGroupLabel("zh-CN", key));
  const enLabels = ISSUE_GROUP_KEYS.map((key) => formatIssueGroupLabel("en", key));

  expect(zhLabels).toEqual([
    "等你定",
    "在做",
    "已开 PR",
    "没开始",
    "最近 7 天关掉",
  ]);
  expect(enLabels).toEqual([
    "Waiting on you",
    "In progress",
    "PR open",
    "Not started",
    "Closed in last 7 days",
  ]);
  expect(new Set(zhLabels).size).toBe(5);
  expect(new Set(enLabels).size).toBe(5);
});

it("formats group counts and issue numbers across locales", () => {
  expect(formatIssueGroupCount("zh-CN", 0)).toBe("0");
  expect(formatIssueGroupCount("en", 12)).toBe("12");
  expect(formatIssueNumber("zh-CN", 534)).toBe("#534");
  expect(formatIssueNumber("en", 101)).toBe("#101");
});
