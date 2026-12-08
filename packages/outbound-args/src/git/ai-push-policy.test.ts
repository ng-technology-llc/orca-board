import { expect, it } from "vitest";
import {
  resolveGitCommandSync,
  validateAiAccountGitPush,
  verifyAiPushSourceRefMatchesBranch,
} from "../index.ts";

function evaluateAiPushRefspec(
  args: readonly string[],
  currentBranch: string | null,
): { readonly ok: boolean } {
  const validated = validateAiAccountGitPush(
    resolveGitCommandSync(args, { mode: "ai-account" }),
  );
  if (!validated.ok || validated.kind !== "push") {
    return { ok: false };
  }
  return verifyAiPushSourceRefMatchesBranch(validated.plan, currentBranch);
}

it("拒绝 refs/heads/HEAD 当源、显式 :HEAD 目标与 HEAD:HEAD", () => {
  const badRefspecs = [
    "refs/heads/HEAD:feat/97",
    "refs/heads/HEAD:refs/heads/feat/97",
    "refs/heads/HEAD",
    "HEAD:HEAD",
    "feat/97:HEAD",
    "refs/heads/feat/97:HEAD",
    "feat/97:refs/heads/HEAD",
    "HEAD:refs/heads/HEAD",
  ];
  for (const spec of badRefspecs) {
    expect(
      evaluateAiPushRefspec(["push", "origin", spec], "feat/97").ok,
      `应拒绝伪装或显式 HEAD 目标：${spec}`,
    ).toBe(false);
  }

  expect(
    verifyAiPushSourceRefMatchesBranch(
      { sourceRef: "refs/heads/HEAD", destinationBranch: "feat/97", hasExplicitSource: true },
      "feat/97",
    ).ok,
  ).toBe(false);
  expect(
    verifyAiPushSourceRefMatchesBranch(
      { sourceRef: "refs/heads/HEAD", destinationBranch: "HEAD", hasExplicitSource: false },
      "feat/97",
    ).ok,
  ).toBe(false);
  expect(
    verifyAiPushSourceRefMatchesBranch(
      { sourceRef: "feat/97", destinationBranch: "HEAD", hasExplicitSource: true },
      "feat/97",
    ).ok,
  ).toBe(false);
  expect(
    verifyAiPushSourceRefMatchesBranch(
      { sourceRef: "HEAD", destinationBranch: "HEAD", hasExplicitSource: true },
      "feat/97",
    ).ok,
  ).toBe(false);
});

it("正常用法：HEAD:<当前分支> 与已检出分支下的单段 HEAD 放行", () => {
  expect(evaluateAiPushRefspec(["push", "origin", "HEAD:feat/97"], "feat/97")).toEqual({ ok: true });
  expect(evaluateAiPushRefspec(["push", "origin", "HEAD:refs/heads/feat/97"], "feat/97")).toEqual({
    ok: true,
  });
  expect(evaluateAiPushRefspec(["push", "origin", "HEAD"], "feat/97")).toEqual({ ok: true });
});

it("拒绝无冒号单段 HEAD~1 / HEAD^ / @{u} / @ 以及 detached HEAD 下的 HEAD 或空 refspec", () => {
  for (const singleSpec of ["HEAD~1", "HEAD^", "HEAD^2", "@{u}", "@{-1}", "@"]) {
    expect(
      evaluateAiPushRefspec(["push", "origin", singleSpec], "feat/97").ok,
      `应拒绝无冒号单段修订引用：${singleSpec}`,
    ).toBe(false);
  }
  expect(
    verifyAiPushSourceRefMatchesBranch(
      { sourceRef: "HEAD~1", destinationBranch: "HEAD~1", hasExplicitSource: false },
      "feat/97",
    ).ok,
  ).toBe(false);

  for (const detached of ["HEAD", null, ""]) {
    expect(evaluateAiPushRefspec(["push", "origin", "HEAD"], detached).ok).toBe(false);
    expect(evaluateAiPushRefspec(["push", "origin"], detached).ok).toBe(false);
    expect(evaluateAiPushRefspec(["push"], detached).ok).toBe(false);
    expect(
      verifyAiPushSourceRefMatchesBranch(
        { sourceRef: "HEAD", destinationBranch: "HEAD", hasExplicitSource: false },
        detached,
      ).ok,
    ).toBe(false);
    expect(verifyAiPushSourceRefMatchesBranch({ hasExplicitSource: false }, detached).ok).toBe(false);
  }
});

it("正常用法：已检出合法分支下单段 <当前分支> 与不写 refspec 放行", () => {
  expect(evaluateAiPushRefspec(["push", "origin", "feat/97"], "feat/97")).toEqual({ ok: true });
  expect(evaluateAiPushRefspec(["push", "origin", "refs/heads/feat/97"], "feat/97")).toEqual({
    ok: true,
  });
  expect(evaluateAiPushRefspec(["push", "origin"], "feat/97")).toEqual({ ok: true });
});

it("拒绝左右同串的修订引用 refspec（HEAD~1:HEAD~1、HEAD^:HEAD^、@{u}:@{u}、@:@）", () => {
  for (const pairSpec of ["HEAD~1:HEAD~1", "HEAD^:HEAD^", "@{u}:@{u}", "@{-1}:@{-1}", "@:@"]) {
    expect(
      evaluateAiPushRefspec(["push", "origin", pairSpec], "feat/97").ok,
      `应拒绝左右同串修订引用：${pairSpec}`,
    ).toBe(false);
  }
  expect(
    verifyAiPushSourceRefMatchesBranch(
      { sourceRef: "HEAD~1", destinationBranch: "HEAD~1", hasExplicitSource: true },
      "feat/97",
    ).ok,
  ).toBe(false);
});

it("正常用法：<当前分支>:<当前分支> 显式同分支推送放行", () => {
  expect(evaluateAiPushRefspec(["push", "origin", "feat/97:feat/97"], "feat/97")).toEqual({
    ok: true,
  });
  expect(
    evaluateAiPushRefspec(["push", "origin", "feat/97:refs/heads/feat/97"], "feat/97"),
  ).toEqual({ ok: true });
  expect(
    evaluateAiPushRefspec(["push", "origin", "refs/heads/feat/97:feat/97"], "feat/97"),
  ).toEqual({ ok: true });
});

it("拒绝非法分支名（含 ~、^、@{、单独 @、双层 refs/heads/ 等）", () => {
  const invalidBranchSpecs = [
    "feat/97~1",
    "feat/97~1:feat/97~1",
    "feat/97^",
    "feat/97^:feat/97^",
    "feat/97@{0}",
    "feat/97@{0}:feat/97@{0}",
    "refs/heads/@",
    "refs/heads/@:refs/heads/@",
    "refs/heads/refs/heads/feat/97",
    "refs/heads/refs/heads/feat/97:refs/heads/refs/heads/feat/97",
    "refs/heads/feat/97:refs/heads/refs/heads/feat/97",
    "a..b:a..b",
    "feat/.hidden:feat/.hidden",
    "feat/x.lock:feat/x.lock",
    "feat//97:feat//97",
    "feat/97.:feat/97.",
  ];
  for (const spec of invalidBranchSpecs) {
    expect(
      evaluateAiPushRefspec(["push", "origin", spec], "feat/97").ok,
      `应拒绝非法分支名 refspec：${spec}`,
    ).toBe(false);
  }
  expect(
    verifyAiPushSourceRefMatchesBranch(
      {
        sourceRef: "refs/heads/refs/heads/feat/97",
        destinationBranch: "refs/heads/feat/97",
        hasExplicitSource: true,
      },
      "feat/97",
    ).ok,
  ).toBe(false);
});

it("正常用法：refs/heads/<当前分支>:refs/heads/<当前分支> 全名引用放行", () => {
  expect(
    evaluateAiPushRefspec(["push", "origin", "refs/heads/feat/97:refs/heads/feat/97"], "feat/97"),
  ).toEqual({ ok: true });
  expect(
    evaluateAiPushRefspec(
      ["push", "origin", "refs/heads/release/v1.2_rc-1:refs/heads/release/v1.2_rc-1"],
      "release/v1.2_rc-1",
    ),
  ).toEqual({ ok: true });
});
