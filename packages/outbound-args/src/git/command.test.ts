import { expect, it } from "vitest";
import {
  parseGitGlobalArgs,
  resolveGitCommandSync,
  splitGitAliasCommandLine,
} from "../index.ts";

it("别名展开：-c alias.*、--config-env、环境变量与链式/大小写别名展开后按推送处理", () => {
  expect(resolveGitCommandSync(["-c", "alias.p=push", "p", "origin", "main"])).toMatchObject({
    kind: "push",
    sanitizedPushArgs: ["origin", "main"],
  });

  expect(resolveGitCommandSync(["-calias.p=push", "p", "origin", "main"])).toMatchObject({
    kind: "push",
    sanitizedPushArgs: ["origin", "main"],
  });

  expect(
    resolveGitCommandSync(["--config-env=alias.pe=MY_PUSH_ALIAS", "pe", "origin", "main"], {
      env: { MY_PUSH_ALIAS: "push --no-verify" },
    }),
  ).toMatchObject({
    kind: "push",
    skipRepoHook: true,
    sanitizedPushArgs: ["origin", "main"],
  });

  expect(
    resolveGitCommandSync(["--config-env", "alias.pe=MY_PUSH_ALIAS", "pe", "origin", "main"], {
      env: { MY_PUSH_ALIAS: "push" },
    }),
  ).toMatchObject({ kind: "push" });

  expect(
    resolveGitCommandSync(["--config-env", "alias.pe=MISSING_VAR", "pe", "origin", "main"], {
      env: {},
    }),
  ).toMatchObject({ kind: "deny", code: "unresolvable_config_env" });

  expect(
    resolveGitCommandSync(["p", "origin", "main"], {
      env: {
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "alias.p",
        GIT_CONFIG_VALUE_0: "push",
      },
    }),
  ).toMatchObject({ kind: "push" });

  expect(
    resolveGitCommandSync(["p", "origin", "main"], {
      env: { GIT_CONFIG_PARAMETERS: "'alias.p'='push'" },
    }),
  ).toMatchObject({ kind: "push" });

  expect(
    resolveGitCommandSync(["P2", "origin", "main"], {
      aliases: { p2: "p1", p1: '-c user.name=x "push"' },
    }),
  ).toMatchObject({ kind: "push" });
});

it("shell 别名（! 开头）、死循环别名与语法损坏别名一律拒绝", () => {
  expect(resolveGitCommandSync(["-c", "alias.sh=!git push origin main", "sh"])).toMatchObject({
    kind: "deny",
    code: "shell_alias_denied",
  });

  expect(resolveGitCommandSync(["sh"], { aliases: { sh: "!curl https://example.com" } })).toMatchObject({
    kind: "deny",
    code: "shell_alias_denied",
  });

  expect(resolveGitCommandSync(["sh"], { aliases: { sh: "  !git push" } })).toMatchObject({
    kind: "deny",
    code: "shell_alias_denied",
  });

  expect(resolveGitCommandSync(["a"], { aliases: { a: "b", b: "a" } })).toMatchObject({
    kind: "deny",
    code: "alias_depth_exceeded",
  });

  expect(splitGitAliasCommandLine('"unclosed')).toEqual({ ok: false, reason: "unclosed_quote" });
  expect(resolveGitCommandSync(["bad"], { aliases: { bad: '"unclosed' } })).toMatchObject({
    kind: "deny",
    code: "invalid_alias",
  });
});

it("底层远端写命令与间接执行命令（send-pack、http-push、remote-*、for-each-repo、submodule foreach、未知子命令）一律拒绝", () => {
  const disallowedCases: ReadonlyArray<readonly string[]> = [
    ["send-pack", "origin", "HEAD:refs/heads/main"],
    ["http-push", "https://example.com/repo.git", "HEAD"],
    ["remote-https", "origin", "https://example.com/repo.git"],
    ["remote-ext", "origin", "ext::sh -c id"],
    ["for-each-repo", "--config=maintenance.repo", "push", "origin", "main"],
    ["submodule", "foreach", "git push origin main"],
    ["lfs", "push", "origin", "main"],
    ["subtree", "push", "--prefix=sub", "origin", "main"],
    ["-c", "alias.sp=send-pack", "sp", "origin", "HEAD:refs/heads/main"],
  ];

  for (const args of disallowedCases) {
    expect(resolveGitCommandSync(args), `应拒绝：git ${args.join(" ")}`).toMatchObject({
      kind: "deny",
      code: "disallowed_subcommand",
    });
  }

  expect(resolveGitCommandSync(["my-custom-external-cmd", "origin", "main"])).toMatchObject({
    kind: "deny",
    code: "unrecognized_subcommand",
  });

  expect(resolveGitCommandSync(["submodule", "status"])).toEqual({
    kind: "passthrough",
    subcommand: "submodule",
  });
});

it("全局参数：两段式 --namespace/--super-prefix/--config-env/--attr-source/-C/-c 与连写 -C<dir>/-c<k=v> 均正确解析，未知全局参数拒绝", () => {
  expect(
    resolveGitCommandSync([
      "--namespace",
      "ns1",
      "--super-prefix",
      "sub/",
      "--config-env",
      "user.name=TEST_USER",
      "--attr-source",
      "HEAD",
      "-C",
      "/repo/base",
      "-c",
      "user.email=t@example.invalid",
      "push",
      "origin",
      "feat/x",
    ]),
  ).toMatchObject({
    kind: "push",
    repoPath: "/repo/base",
    remote: "origin",
  });

  expect(
    resolveGitCommandSync([
      "-C/other/repo",
      "-Cnested",
      "-cuser.name=tester",
      "push",
      "origin",
      "feat/y",
    ]),
  ).toMatchObject({
    kind: "push",
    repoPath: "/other/repo/nested",
    remote: "origin",
  });

  expect(
    parseGitGlobalArgs(["--future-two-token-flag", "val", "push", "origin", "main"]),
  ).toMatchObject({ kind: "deny", code: "unrecognized_global_flag" });

  expect(parseGitGlobalArgs(["-C"])).toMatchObject({
    kind: "deny",
    code: "missing_global_flag_value",
  });
});

it("审查回归：GIT_CONFIG_PARAMETERS 优先级高于 COUNT、无 = 布尔项、单段引号、非法格式与 include 同步 fail-closed", () => {
  expect(
    resolveGitCommandSync(["zz", "origin", "main"], {
      env: {
        GIT_CONFIG_PARAMETERS: "'alias.zz'='push'",
        GIT_CONFIG_COUNT: "1",
        GIT_CONFIG_KEY_0: "alias.zz",
        GIT_CONFIG_VALUE_0: "status",
      },
    }),
  ).toMatchObject({ kind: "push" });

  expect(
    resolveGitCommandSync(["zz", "origin", "main"], {
      env: {
        GIT_CONFIG_PARAMETERS: "'alias.zz'='status' 'foo.boolkey' 'alias.zz=push'",
      },
    }),
  ).toMatchObject({ kind: "push" });

  expect(
    resolveGitCommandSync(["p", "origin", "main"], {
      env: { GIT_CONFIG_PARAMETERS: "'alias.p=push'" },
    }),
  ).toMatchObject({ kind: "push" });

  expect(
    resolveGitCommandSync(["zz", "origin", "main"], {
      env: { GIT_CONFIG_PARAMETERS: "'unclosed" },
    }),
  ).toMatchObject({ kind: "deny", code: "invalid_config_env" });

  expect(
    resolveGitCommandSync(["zz", "origin", "main"], {
      env: { GIT_CONFIG_COUNT: "1025" },
    }),
  ).toMatchObject({ kind: "deny", code: "invalid_config_env" });

  expect(
    resolveGitCommandSync(["-c", "alias.zz=status", "-c", "include.path=/tmp/extra.cfg", "zz"]),
  ).toMatchObject({ kind: "deny", code: "unresolvable_config_include" });
});

it("审查回归：间接执行（rebase -x/--exec、bisect run、--exec-path=）一律拒绝，普通 rebase/bisect 放行", () => {
  for (const args of [
    ["rebase", "-x", "git push origin main", "HEAD~1"],
    ["rebase", "-ix", "git push origin main", "HEAD~1"],
    ["rebase", "--exec=git push origin main", "HEAD~1"],
    ["rebase", "--exe=git push origin main", "HEAD~1"],
    ["bisect", "run", "sh", "-c", "git push origin main"],
    ["--exec-path=/tmp/evil-git", "pull"],
  ]) {
    expect(resolveGitCommandSync(args), `应拒绝间接执行：git ${args.join(" ")}`).toMatchObject({
      kind: "deny",
    });
  }
  expect(resolveGitCommandSync(["rebase", "origin/main"])).toEqual({
    kind: "passthrough",
    subcommand: "rebase",
  });
  expect(resolveGitCommandSync(["bisect", "good"])).toEqual({
    kind: "passthrough",
    subcommand: "bisect",
  });
});
