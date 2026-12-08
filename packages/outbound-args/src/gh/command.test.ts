import { expect, it } from "vitest";
import { analyzeGhCommand, parseGhRepoRef, verifyGhTargetRepo } from "../index.ts";

it("parseGhRepoRef 与 verifyGhTargetRepo 归一化多种仓库格式并精确校验绑定项目", () => {
  expect(parseGhRepoRef("Org/Repo")).toEqual({
    host: "github.com",
    owner: "org",
    repo: "repo",
    canonical: "github.com/org/repo",
  });
  expect(parseGhRepoRef("github.com/Org/Repo.git")).toEqual({
    host: "github.com",
    owner: "org",
    repo: "repo",
    canonical: "github.com/org/repo",
  });
  expect(parseGhRepoRef("https://github.com/Org/Repo.git")).toEqual({
    host: "github.com",
    owner: "org",
    repo: "repo",
    canonical: "github.com/org/repo",
  });
  expect(parseGhRepoRef("git@github.com:Org/Repo.git")).toEqual({
    host: "github.com",
    owner: "org",
    repo: "repo",
    canonical: "github.com/org/repo",
  });
  expect(parseGhRepoRef("not-a-valid-repo")).toBeNull();

  expect(
    verifyGhTargetRepo({ rawRepos: ["Org/Repo"], boundRepo: "git@github.com:org/repo.git" }),
  ).toEqual({
    ok: true,
    targetRepo: {
      host: "github.com",
      owner: "org",
      repo: "repo",
      canonical: "github.com/org/repo",
    },
  });

  expect(
    verifyGhTargetRepo({ rawRepos: ["other-org/other-repo"], boundRepo: "org/repo" }),
  ).toMatchObject({ ok: false, code: "repo_mismatch" });

  expect(
    verifyGhTargetRepo({ rawRepos: ["org/repo", "other/repo"], boundRepo: "org/repo" }),
  ).toMatchObject({ ok: false, code: "conflicting_target_repo" });

  expect(
    verifyGhTargetRepo({ rawRepos: ["bad-format"], boundRepo: "org/repo" }),
  ).toMatchObject({ ok: false, code: "invalid_target_repo" });
});

it("gh -R/--repo（前置、中间、后置、连写、短参数簇）与 GH_REPO 与绑定项目不一致时明确拒绝", () => {
  const mismatchCases: ReadonlyArray<{
    readonly args: readonly string[];
    readonly env?: Readonly<Record<string, string | undefined>>;
  }> = [
    { args: ["issue", "comment", "97", "-R", "other-org/other-repo", "-b", "hi"] },
    { args: ["-R", "other-org/other-repo", "issue", "comment", "97", "-b", "hi"] },
    { args: ["issue", "--repo=other-org/other-repo", "comment", "97", "-b", "hi"] },
    { args: ["pr", "comment", "12", "-Rother-org/other-repo", "-b", "hi"] },
    { args: ["issue", "view", "97", "-cR", "other-org/other-repo"] },
    { args: ["issue", "comment", "97", "-b", "hi"], env: { GH_REPO: "other-org/other-repo" } },
  ];

  for (const tc of mismatchCases) {
    const res = analyzeGhCommand(tc.args, {
      boundRepo: "ng-technology-llc/orca-board",
      ...(tc.env !== undefined ? { env: tc.env } : {}),
    });
    expect(res, `应拒绝跨仓：gh ${tc.args.join(" ")}`).toMatchObject({
      kind: "deny",
      code: "repo_mismatch",
    });
  }

  expect(
    analyzeGhCommand(["issue", "comment", "97", "-R", "ng-technology-llc/orca-board", "-b", "hi"], {
      boundRepo: "https://github.com/ng-technology-llc/orca-board.git",
    }),
  ).toMatchObject({
    kind: "outbound",
    targetRepo: { canonical: "github.com/ng-technology-llc/orca-board" },
  });
});

it("未知前置参数与未知 gh 子命令（别名/扩展）在 guard 与 strict-allowlist 模式下均 fail-closed 拒绝", () => {
  expect(
    analyzeGhCommand(["--unknown-global", "issue", "comment", "1", "-b", "hi"]),
  ).toMatchObject({ kind: "deny", code: "unrecognized_global_flag" });

  expect(analyzeGhCommand(["my-custom-alias", "1", "-b", "hi"])).toMatchObject({
    kind: "deny",
    code: "unrecognized_subcommand",
  });

  expect(
    analyzeGhCommand(["gist", "create", "secret.txt"], { mode: "strict-allowlist" }),
  ).toMatchObject({ kind: "deny", code: "action_not_allowed" });

  expect(
    analyzeGhCommand(["pr", "merge", "10"], { mode: "strict-allowlist" }),
  ).toMatchObject({ kind: "deny", code: "action_not_allowed" });

  expect(
    analyzeGhCommand(["-R", "org/repo", "issue", "view", "5"], {
      mode: "strict-allowlist",
      boundRepo: "org/repo",
    }),
  ).toMatchObject({
    kind: "passthrough",
    group: "issue",
    action: "view",
  });
});
