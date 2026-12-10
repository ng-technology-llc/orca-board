import { expect, it } from "vitest";
import {
  parseRevListParentsLine,
  selectEffectiveBaseRef,
} from "./effective-base.ts";

const SHA_A = "1111111111111111111111111111111111111111";
const SHA_B = "2222222222222222222222222222222222222222";
const SHA_H = "3333333333333333333333333333333333333333";
const SHA_H2 = "4444444444444444444444444444444444444444";
const SHA_M = "5555555555555555555555555555555555555555";
const SHA_EXTRA = "6666666666666666666666666666666666666666";

it("parseRevListParentsLine 正确解析空行、根提交、普通提交、双父合并与多父合并", () => {
  expect(parseRevListParentsLine("")).toBeNull();
  expect(parseRevListParentsLine("   \n")).toBeNull();
  expect(parseRevListParentsLine(`${SHA_A}\n`)).toEqual({
    commitSha: SHA_A,
    parents: [],
  });
  expect(parseRevListParentsLine(`${SHA_H} ${SHA_A}\n`)).toEqual({
    commitSha: SHA_H,
    parents: [SHA_A],
  });
  expect(parseRevListParentsLine(`${SHA_M} ${SHA_B} ${SHA_H}\n`)).toEqual({
    commitSha: SHA_M,
    parents: [SHA_B, SHA_H],
  });
  expect(parseRevListParentsLine(`${SHA_M} ${SHA_B} ${SHA_H} ${SHA_EXTRA}\n`)).toEqual({
    commitSha: SHA_M,
    parents: [SHA_B, SHA_H, SHA_EXTRA],
  });
});

it("selectEffectiveBaseRef 在工作区检出本 PR 头的双父试合并提交时返回第一个父提交", () => {
  expect(
    selectEffectiveBaseRef({
      recordedBaseRef: SHA_A,
      prHeadSha: SHA_H,
      checkedOut: { commitSha: SHA_M, parents: [SHA_B, SHA_H] },
    }),
  ).toBe(SHA_B);
});

it("selectEffectiveBaseRef 在非试合并提交、检出 PR 头本身、PR 头已前进或非双父提交时沿用 PR 记下的基准", () => {
  // 检出的是普通单父 PR 头
  expect(
    selectEffectiveBaseRef({
      recordedBaseRef: SHA_A,
      prHeadSha: SHA_H,
      checkedOut: { commitSha: SHA_H, parents: [SHA_A] },
    }),
  ).toBe(SHA_A);

  // 检出的是 PR 头本身，且 PR 头是把主干合进 PR 分支的合并提交（^1=旧 PR 头，^2=主干 B）
  expect(
    selectEffectiveBaseRef({
      recordedBaseRef: SHA_A,
      prHeadSha: SHA_H2,
      checkedOut: { commitSha: SHA_H2, parents: [SHA_H, SHA_B] },
    }),
  ).toBe(SHA_A);

  // 检出的试合并提交对应旧 PR 头，PR 之后又推了新提交 H2
  expect(
    selectEffectiveBaseRef({
      recordedBaseRef: SHA_A,
      prHeadSha: SHA_H2,
      checkedOut: { commitSha: SHA_M, parents: [SHA_B, SHA_H] },
    }),
  ).toBe(SHA_A);

  // 浅克隆无父提交、未出生 HEAD、或多父章鱼合并均回退原样基准引用
  expect(
    selectEffectiveBaseRef({
      recordedBaseRef: "main",
      prHeadSha: SHA_H,
      checkedOut: { commitSha: SHA_M, parents: [] },
    }),
  ).toBe("main");
  expect(
    selectEffectiveBaseRef({
      recordedBaseRef: "main",
      prHeadSha: SHA_H,
      checkedOut: null,
    }),
  ).toBe("main");
  expect(
    selectEffectiveBaseRef({
      recordedBaseRef: SHA_A,
      prHeadSha: SHA_H,
      checkedOut: { commitSha: SHA_M, parents: [SHA_B, SHA_H, SHA_EXTRA] },
    }),
  ).toBe(SHA_A);

  // 退化自指情形同样不采用
  expect(
    selectEffectiveBaseRef({
      recordedBaseRef: SHA_A,
      prHeadSha: SHA_H,
      checkedOut: { commitSha: SHA_H, parents: [SHA_B, SHA_H] },
    }),
  ).toBe(SHA_A);
});
