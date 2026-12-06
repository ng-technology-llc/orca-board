import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  analyzeGitArgs,
  findRealGitBinary,
  parsePrePushUpdates,
  runGitWrapper,
  stripInjectedHooksPathParam,
} from "./check-git-push.ts";
import {
  buildFakeGitHubToken,
  buildFakePrivateConfigToml,
  buildFakeStripeKey,
  createIsolatedToolBin,
  spawnCommand,
} from "./guard-test-helpers.ts";

const SCRIPT_PATH = resolve(import.meta.dirname, "check-git-push.ts");
const SHIM_SCRIPT_PATH = resolve(import.meta.dirname, "git-push-shim.sh");
const E2E_TIMEOUT_MS = 30_000;

async function runRealGit(
  realGitPath: string,
  cwd: string,
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): Promise<string> {
  const res = await spawnCommand({ bin: realGitPath, args, cwd, env });
  if (res.code !== 0) {
    throw new Error(
      `git ${args.join(" ")} 失败（exit=${String(res.code)}）：${res.stderr}`,
    );
  }
  return res.stdout.trim();
}

describe("git 参数识别、pre-push 输入解析与配置参数清理", () => {
  it("非 push、帮助与版本命令一律放行，push 正确拆分全局参数并处理 --no-verify", () => {
    const passthroughCases: ReadonlyArray<readonly string[]> = [
      [],
      ["status"],
      ["diff", "--stat"],
      ["log", "-n", "5"],
      ["commit", "-m", "fix push handling"],
      ["-C", "/tmp/repo", "rev-parse", "HEAD"],
      ["--version"],
      ["--version", "push"],
      ["--help", "push"],
      ["push", "--help"],
      ["push", "-h"],
    ];

    for (const args of passthroughCases) {
      expect(
        analyzeGitArgs(args),
        `应放行：git ${args.join(" ")}`,
      ).toEqual({ kind: "passthrough" });
    }

    expect(
      analyzeGitArgs(["-C", "/tmp/repo", "-c", "user.name=t", "push", "origin", "main"]),
    ).toEqual({
      kind: "push",
      globalArgs: ["-C", "/tmp/repo", "-c", "user.name=t"],
      sanitizedPushArgs: ["origin", "main"],
      skipRepoHook: false,
    });

    expect(
      analyzeGitArgs(["push", "--no-verify", "origin", "main"]),
    ).toEqual({
      kind: "push",
      globalArgs: [],
      sanitizedPushArgs: ["origin", "main"],
      skipRepoHook: true,
    });

    // --verify 位于 --no-verify 之后时恢复执行仓库钩子
    expect(
      analyzeGitArgs(["push", "--no-verify", "--verify", "origin", "main"]),
    ).toEqual({
      kind: "push",
      globalArgs: [],
      sanitizedPushArgs: ["--verify", "origin", "main"],
      skipRepoHook: false,
    });

    // -- 之后的 --no-verify 视为参数而非选项
    expect(
      analyzeGitArgs(["push", "origin", "--", "--no-verify"]),
    ).toEqual({
      kind: "push",
      globalArgs: [],
      sanitizedPushArgs: ["origin", "--", "--no-verify"],
      skipRepoHook: false,
    });

    // -o / --push-option / --repo / --receive-pack / --exec 后跟 -h 或 --help 时是参数值，不是看帮助（#51 第 8 条）
    expect(
      analyzeGitArgs(["push", "-o", "-h", "--no-verify", "origin", "main"]),
    ).toEqual({
      kind: "push",
      globalArgs: [],
      sanitizedPushArgs: ["-o", "-h", "origin", "main"],
      skipRepoHook: true,
    });
    expect(
      analyzeGitArgs(["push", "--push-option", "--help", "--no-verify", "origin", "main"]),
    ).toEqual({
      kind: "push",
      globalArgs: [],
      sanitizedPushArgs: ["--push-option", "--help", "origin", "main"],
      skipRepoHook: true,
    });
    expect(
      analyzeGitArgs(["push", "-fo", "-h", "--no-verify", "origin", "main"]),
    ).toEqual({
      kind: "push",
      globalArgs: [],
      sanitizedPushArgs: ["-fo", "-h", "origin", "main"],
      skipRepoHook: true,
    });
    expect(
      analyzeGitArgs(["push", "--repo", "-h", "origin", "main"]),
    ).toEqual({
      kind: "push",
      globalArgs: [],
      sanitizedPushArgs: ["--repo", "-h", "origin", "main"],
      skipRepoHook: false,
    });
  });

  it("parsePrePushUpdates 用 Zod 校验 4 列格式与合法 SHA", () => {
    const shaA = "a".repeat(40);
    const shaB = "0".repeat(40);
    expect(
      parsePrePushUpdates(
        `refs/heads/main ${shaA} refs/heads/main ${shaB}\n\n`,
      ),
    ).toEqual([
      {
        localRef: "refs/heads/main",
        localSha: shaA,
        remoteRef: "refs/heads/main",
        remoteSha: shaB,
      },
    ]);

    expect(() => parsePrePushUpdates("bad-line-only-two-cols abc")).toThrow();
    expect(() =>
      parsePrePushUpdates(`refs/heads/main not-a-sha refs/heads/main ${shaB}`),
    ).toThrow();
  });

  it("stripInjectedHooksPathParam 只移除注入的 core.hooksPath，保留原有 -c 参数", () => {
    expect(
      stripInjectedHooksPathParam(
        "'core.hooksPath'='/tmp/injected-hooks'",
        "/tmp/injected-hooks",
      ),
    ).toBeUndefined();

    expect(
      stripInjectedHooksPathParam(
        "'user.name'='tester' 'core.hooksPath'='/tmp/injected-hooks'",
        "/tmp/injected-hooks",
      ),
    ).toBe("'user.name'='tester'");
  });
});

describe("找真 git 与防自递归", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "orca-git-find-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("跳过替身启动脚本和符号链接找到真 git，并支持 ORCA_BOARD_REAL_GIT 与递归保护", async () => {
    const shimDir = join(tempDir, "shim-bin");
    const linkDir = join(tempDir, "link-bin");
    const realDir = join(tempDir, "real-bin");
    await mkdir(shimDir);
    await mkdir(linkDir);
    await mkdir(realDir);

    const shimBin = join(shimDir, "git");
    await writeFile(
      shimBin,
      `#!/usr/bin/env bash\nexec "${SHIM_SCRIPT_PATH}" "$@"\n`,
      "utf8",
    );
    await chmod(shimBin, 0o755);

    const linkBin = join(linkDir, "git");
    await symlink(SHIM_SCRIPT_PATH, linkBin);

    const realBin = join(realDir, "git");
    await writeFile(realBin, "#!/usr/bin/env bash\necho real-git\n", "utf8");
    await chmod(realBin, 0o755);

    const pathEnv = [shimDir, linkDir, realDir].join(delimiter);

    expect(await findRealGitBinary({ env: { PATH: pathEnv } })).toBe(realBin);
    expect(
      await findRealGitBinary({
        env: { PATH: pathEnv, ORCA_BOARD_GIT_SHIM: shimBin },
      }),
    ).toBe(realBin);
    expect(
      await findRealGitBinary({
        env: { PATH: "", ORCA_BOARD_REAL_GIT: realBin },
      }),
    ).toBe(realBin);
    expect(
      await findRealGitBinary({
        env: { PATH: "", ORCA_BOARD_REAL_GIT: shimBin },
      }),
    ).toBeNull();

    let stderrOut = "";
    const code = await runGitWrapper(["status"], {
      env: { ORCA_BOARD_GIT_DEPTH: "4", ORCA_BOARD_REAL_GIT: realBin },
      homeDir: tempDir,
      cwd: tempDir,
      writeStderr: (t) => {
        stderrOut += t;
      },
    });
    expect(code).toBe(1);
    expect(stderrOut).toContain("递归");
  });
});

describe("本地裸仓库 + 真实 git 与 gitleaks 端到端测试", () => {
  let tempDir: string;
  let fakeHomeDir: string;
  let fakePrivateConfigPath: string;
  let toolBinDir: string;
  let realGitPath: string;
  let shimDir: string;
  let shimGit: string;
  let remoteRepo: string;
  let localRepo: string;
  let baseEnv: Record<string, string | undefined>;

  async function commitFile(
    repoDir: string,
    fileName: string,
    content: string,
    message: string,
  ): Promise<string> {
    await writeFile(join(repoDir, fileName), content, "utf8");
    await runRealGit(realGitPath, repoDir, ["add", fileName], baseEnv);
    await runRealGit(
      realGitPath,
      repoDir,
      [
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "-q",
        "-m",
        message,
      ],
      baseEnv,
    );
    return runRealGit(realGitPath, repoDir, ["rev-parse", "HEAD"], baseEnv);
  }

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "orca-push-guard-e2e-"));
    fakeHomeDir = join(tempDir, "fake-home");
    await mkdir(fakeHomeDir);
    fakePrivateConfigPath = join(tempDir, "fake-gitleaks-private.toml");
    await writeFile(fakePrivateConfigPath, buildFakePrivateConfigToml(), "utf8");

    const tools = await createIsolatedToolBin({
      dir: join(tempDir, "tool-bin"),
      hostEnv: process.env,
      includeGit: true,
      includeGitleaks: true,
    });
    toolBinDir = tools.binDir;
    if (tools.realGitPath === null) {
      throw new Error("测试环境未找到真 git");
    }
    realGitPath = tools.realGitPath;

    shimDir = join(tempDir, "shim-bin");
    await mkdir(shimDir);
    shimGit = join(shimDir, "git");
    await writeFile(
      shimGit,
      `#!/usr/bin/env bash\nexec env ORCA_BOARD_GIT_SHIM="$0" "${SHIM_SCRIPT_PATH}" "$@"\n`,
      "utf8",
    );
    await chmod(shimGit, 0o755);

    baseEnv = {
      PATH: [shimDir, toolBinDir].join(delimiter),
      HOME: fakeHomeDir,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      ORCA_BOARD_NODE_BIN: process.execPath,
      ORCA_BOARD_PRIVATE_GITLEAKS: fakePrivateConfigPath,
    };

    remoteRepo = join(tempDir, "remote.git");
    localRepo = join(tempDir, "local-repo");
    await mkdir(remoteRepo);
    await mkdir(localRepo);
    await runRealGit(realGitPath, remoteRepo, ["init", "--bare", "-q", "-b", "main"], baseEnv);
    await runRealGit(realGitPath, localRepo, ["init", "-q", "-b", "main"], baseEnv);
    await runRealGit(realGitPath, localRepo, ["remote", "add", "origin", remoteRepo], baseEnv);

    await commitFile(localRepo, "README.md", "初始干净内容\n", "init");
    await runRealGit(realGitPath, localRepo, ["push", "-q", "-u", "origin", "main"], baseEnv);
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it(
    "普通 git 命令直接走快速通道不启动 Node 且保持快速",
    async () => {
      // 把 ORCA_BOARD_NODE_BIN 指向不存在路径：若非 push 误启 Node 会直接失败
      const noNodeEnv: Record<string, string | undefined> = {
        ...baseEnv,
        ORCA_BOARD_NODE_BIN: join(tempDir, "must-not-spawn-node"),
      };

      const start = performance.now();
      for (let i = 0; i < 15; i += 1) {
        const res = await spawnCommand({
          bin: shimGit,
          args: ["rev-parse", "--is-inside-work-tree"],
          cwd: localRepo,
          env: noNodeEnv,
        });
        expect(res.code).toBe(0);
        expect(res.stdout.trim()).toBe("true");
      }
      const elapsedMs = performance.now() - start;
      expect(elapsedMs).toBeLessThan(1500);
    },
    E2E_TIMEOUT_MS,
  );

  it(
    "干净提交照常推（经替身与直接 node tools/check-git-push.ts 均通过）",
    async () => {
      const sha1 = await commitFile(localRepo, "clean1.txt", "干净提交一\n", "clean 1");
      const push1 = await spawnCommand({
        bin: shimGit,
        args: ["push", "origin", "main"],
        cwd: localRepo,
        env: baseEnv,
      });
      expect(push1.code, push1.stderr).toBe(0);
      expect(
        await runRealGit(realGitPath, remoteRepo, ["rev-parse", "refs/heads/main"], baseEnv),
      ).toBe(sha1);

      const sha2 = await commitFile(localRepo, "clean2.txt", "干净提交二\n", "clean 2");
      const push2 = await spawnCommand({
        bin: process.execPath,
        args: [SCRIPT_PATH, "push", "origin", "main"],
        cwd: localRepo,
        env: baseEnv,
      });
      expect(push2.code, push2.stderr).toBe(0);
      expect(
        await runRealGit(realGitPath, remoteRepo, ["rev-parse", "refs/heads/main"], baseEnv),
      ).toBe(sha2);

      // 删远端分支跳过扫描、照常成功
      await runRealGit(realGitPath, localRepo, ["checkout", "-q", "-b", "temp-del"], baseEnv);
      await runRealGit(realGitPath, localRepo, ["push", "-q", "origin", "temp-del"], baseEnv);
      const delRes = await spawnCommand({
        bin: shimGit,
        args: ["push", "origin", "--delete", "temp-del"],
        cwd: localRepo,
        env: baseEnv,
      });
      expect(delRes.code, delRes.stderr).toBe(0);
    },
    E2E_TIMEOUT_MS,
  );

  it(
    "推送提交带假密钥或假私人词时被拦（含 --no-verify），不回显原值且远端不被更新",
    async () => {
      const remoteBefore = await runRealGit(
        realGitPath,
        remoteRepo,
        ["rev-parse", "refs/heads/main"],
        baseEnv,
      );
      const fakeToken = buildFakeGitHubToken();
      await commitFile(localRepo, "secret.txt", `token=${fakeToken}\n`, "add secret");

      const blockedSecret = await spawnCommand({
        bin: shimGit,
        args: ["push", "origin", "main"],
        cwd: localRepo,
        env: baseEnv,
      });
      expect(blockedSecret.code).not.toBe(0);
      expect(blockedSecret.stderr).toContain("github-pat");
      expect(blockedSecret.stderr).toContain("默认密钥规则");
      expect(blockedSecret.stderr).toContain("已打码");
      expect(blockedSecret.stderr).not.toContain(fakeToken);
      expect(
        await runRealGit(realGitPath, remoteRepo, ["rev-parse", "refs/heads/main"], baseEnv),
      ).toBe(remoteBefore);

      // 即使加 --no-verify 也不能绕过防泄露检查
      const blockedNoVerify = await spawnCommand({
        bin: shimGit,
        args: ["push", "--no-verify", "origin", "main"],
        cwd: localRepo,
        env: baseEnv,
      });
      expect(blockedNoVerify.code).not.toBe(0);
      expect(blockedNoVerify.stderr).toContain("github-pat");
      expect(
        await runRealGit(realGitPath, remoteRepo, ["rev-parse", "refs/heads/main"], baseEnv),
      ).toBe(remoteBefore);

      // 即使传 -o -h --no-verify 也不能把 -h 误判为帮助绕过（#51 第 8 条）
      await runRealGit(
        realGitPath,
        remoteRepo,
        ["config", "receive.advertisePushOptions", "true"],
        baseEnv,
      );
      const blockedPushOptHelp = await spawnCommand({
        bin: shimGit,
        args: ["push", "-o", "-h", "--no-verify", "origin", "main"],
        cwd: localRepo,
        env: baseEnv,
      });
      expect(blockedPushOptHelp.code).not.toBe(0);
      expect(blockedPushOptHelp.stderr).toContain("github-pat");
      expect(
        await runRealGit(realGitPath, remoteRepo, ["rev-parse", "refs/heads/main"], baseEnv),
      ).toBe(remoteBefore);

      // 回退到远端位置，换测试假私人词
      await runRealGit(realGitPath, localRepo, ["reset", "--hard", remoteBefore], baseEnv);
      await commitFile(
        localRepo,
        "notes.txt",
        "部署在 fake-host-alpha-88 上\n",
        "add private host",
      );

      const blockedPrivate = await spawnCommand({
        bin: shimGit,
        args: ["push", "origin", "main"],
        cwd: localRepo,
        env: baseEnv,
      });
      expect(blockedPrivate.code).not.toBe(0);
      expect(blockedPrivate.stderr).toContain("fake-private-host");
      expect(blockedPrivate.stderr).toContain("本机私人词规则");
      expect(blockedPrivate.stderr).not.toContain("fake-host-alpha-88");
      expect(
        await runRealGit(realGitPath, remoteRepo, ["rev-parse", "refs/heads/main"], baseEnv),
      ).toBe(remoteBefore);
    },
    E2E_TIMEOUT_MS,
  );

  it(
    "新分支只查远端还没有的提交：不重复拦远端已有历史，新分支自带问题会被拦",
    async () => {
      // 模拟远端历史上已经存在一个含假密钥的旧提交（直接用真 git 推到裸仓库）
      const fakeToken = buildFakeGitHubToken();
      await commitFile(localRepo, "legacy.txt", `legacy=${fakeToken}\n`, "legacy remote commit");
      await runRealGit(realGitPath, localRepo, ["push", "-q", "origin", "main"], baseEnv);

      // 从该提交切新分支，只新增一个干净提交 -> 推送新分支应放行
      await runRealGit(realGitPath, localRepo, ["checkout", "-q", "-b", "feat/clean-new"], baseEnv);
      const cleanNewSha = await commitFile(
        localRepo,
        "feature.txt",
        "新分支上的干净改动\n",
        "clean feature",
      );

      const pushCleanNew = await spawnCommand({
        bin: shimGit,
        args: ["push", "-u", "origin", "feat/clean-new"],
        cwd: localRepo,
        env: baseEnv,
      });
      expect(pushCleanNew.code, pushCleanNew.stderr).toBe(0);
      expect(
        await runRealGit(realGitPath, remoteRepo, ["rev-parse", "refs/heads/feat/clean-new"], baseEnv),
      ).toBe(cleanNewSha);

      // 再切一个新分支，新增含假私人词的提交 -> 必须拦下
      await runRealGit(realGitPath, localRepo, ["checkout", "-q", "-b", "feat/dirty-new", "main"], baseEnv);
      await commitFile(
        localRepo,
        "dirty.txt",
        "包含 fake-private-codename-xyz99\n",
        "dirty feature",
      );

      const pushDirtyNew = await spawnCommand({
        bin: shimGit,
        args: ["push", "origin", "feat/dirty-new"],
        cwd: localRepo,
        env: baseEnv,
      });
      expect(pushDirtyNew.code).not.toBe(0);
      expect(pushDirtyNew.stderr).toContain("fake-private-codename");
      expect(pushDirtyNew.stderr).not.toContain("fake-private-codename-xyz99");
    },
    E2E_TIMEOUT_MS,
  );

  it(
    "缺 gitleaks 或缺私人词配置时推送被拦，别的 git 命令不受影响",
    async () => {
      const remoteBefore = await runRealGit(
        realGitPath,
        remoteRepo,
        ["rev-parse", "refs/heads/main"],
        baseEnv,
      );
      await commitFile(localRepo, "ok.txt", "干净内容\n", "clean commit");

      // 1. 缺 gitleaks
      const noGitleaksEnv: Record<string, string | undefined> = {
        ...baseEnv,
        ORCA_BOARD_GITLEAKS_BIN: join(tempDir, "no-such-gitleaks"),
      };
      const statusWithoutGitleaks = await spawnCommand({
        bin: shimGit,
        args: ["status", "--short"],
        cwd: localRepo,
        env: noGitleaksEnv,
      });
      expect(statusWithoutGitleaks.code).toBe(0);

      const pushWithoutGitleaks = await spawnCommand({
        bin: shimGit,
        args: ["push", "origin", "main"],
        cwd: localRepo,
        env: noGitleaksEnv,
      });
      expect(pushWithoutGitleaks.code).not.toBe(0);
      expect(pushWithoutGitleaks.stderr).toContain("未找到 gitleaks");
      expect(
        await runRealGit(realGitPath, remoteRepo, ["rev-parse", "refs/heads/main"], baseEnv),
      ).toBe(remoteBefore);

      // 2. 缺本机私人词配置
      const noPrivEnv: Record<string, string | undefined> = {
        ...baseEnv,
        ORCA_BOARD_PRIVATE_GITLEAKS: undefined,
      };
      const statusWithoutPriv = await spawnCommand({
        bin: shimGit,
        args: ["log", "-n", "1", "--oneline"],
        cwd: localRepo,
        env: noPrivEnv,
      });
      expect(statusWithoutPriv.code).toBe(0);

      const pushWithoutPriv = await spawnCommand({
        bin: shimGit,
        args: ["push", "origin", "main"],
        cwd: localRepo,
        env: noPrivEnv,
      });
      expect(pushWithoutPriv.code).not.toBe(0);
      expect(pushWithoutPriv.stderr).toContain("缺本机私人词配置");
      expect(
        await runRealGit(realGitPath, remoteRepo, ["rev-parse", "refs/heads/main"], baseEnv),
      ).toBe(remoteBefore);
    },
    E2E_TIMEOUT_MS,
  );

  it(
    "仓库自带的 .git/hooks/pre-push 与局部 core.hooksPath 钩子照样会跑且按其退出码生效",
    async () => {
      // 场景 A：默认 .git/hooks/pre-push
      const defaultHookMarker = join(tempDir, "default-hook.log");
      const defaultHookPath = join(localRepo, ".git", "hooks", "pre-push");
      await writeFile(
        defaultHookPath,
        [
          "#!/usr/bin/env bash",
          `printf 'ARGS:%s|PARAMS:%s\\n' "$*" "\${GIT_CONFIG_PARAMETERS:-}" > "${defaultHookMarker}"`,
          `cat >> "${defaultHookMarker}"`,
          "",
        ].join("\n"),
        "utf8",
      );
      await chmod(defaultHookPath, 0o755);

      const shaA = await commitFile(localRepo, "hook-a.txt", "干净 A\n", "hook a");
      const resA = await spawnCommand({
        bin: shimGit,
        args: ["push", "origin", "main"],
        cwd: localRepo,
        env: baseEnv,
      });
      expect(resA.code, resA.stderr).toBe(0);
      const markerA = await readFile(defaultHookMarker, "utf8");
      expect(markerA).toContain(`ARGS:origin ${remoteRepo}`);
      expect(markerA).toContain(shaA);
      // 不把临时注入的 core.hooksPath 泄漏给仓库自己的钩子
      expect(markerA).not.toContain("git-push-hooks");

      // 场景 B：仓库自己配了局部 core.hooksPath（相对路径，类似 .githooks / husky）
      const customHooksDir = join(localRepo, ".my-hooks");
      await mkdir(customHooksDir);
      const customHookMarker = join(tempDir, "custom-hook.log");
      const customHookPath = join(customHooksDir, "pre-push");
      await writeFile(
        customHookPath,
        [
          "#!/usr/bin/env bash",
          `printf 'CUSTOM_RAN:%s\\n' "$1" > "${customHookMarker}"`,
          "cat >/dev/null",
          "",
        ].join("\n"),
        "utf8",
      );
      await chmod(customHookPath, 0o755);
      await runRealGit(realGitPath, localRepo, ["config", "core.hooksPath", ".my-hooks"], baseEnv);

      const subDir = join(localRepo, "nested");
      await mkdir(subDir);
      const shaB = await commitFile(localRepo, "hook-b.txt", "干净 B\n", "hook b");
      const resB = await spawnCommand({
        bin: shimGit,
        args: ["-C", subDir, "push", "origin", "main"],
        cwd: tempDir,
        env: baseEnv,
      });
      expect(resB.code, resB.stderr).toBe(0);
      expect((await readFile(customHookMarker, "utf8")).trim()).toBe("CUSTOM_RAN:origin");
      expect(
        await runRealGit(realGitPath, remoteRepo, ["rev-parse", "refs/heads/main"], baseEnv),
      ).toBe(shaB);

      // 场景 C：仓库自己的 pre-push 钩子返回非 0 时，照样拦下推送
      await writeFile(
        customHookPath,
        "#!/usr/bin/env bash\necho 'REPO_HOOK_REJECTED' >&2\nexit 3\n",
        "utf8",
      );
      await chmod(customHookPath, 0o755);
      await commitFile(localRepo, "hook-c.txt", "干净 C\n", "hook c");
      const resC = await spawnCommand({
        bin: shimGit,
        args: ["push", "origin", "main"],
        cwd: localRepo,
        env: baseEnv,
      });
      expect(resC.code).not.toBe(0);
      expect(resC.stderr).toContain("REPO_HOOK_REJECTED");
      expect(
        await runRealGit(realGitPath, remoteRepo, ["rev-parse", "refs/heads/main"], baseEnv),
      ).toBe(shaB);
    },
    E2E_TIMEOUT_MS,
  );

  it(
    "同一行带 gitleaks:allow 的假密钥与假私人词照样被拦（#37）",
    async () => {
      const remoteBefore = await runRealGit(
        realGitPath,
        remoteRepo,
        ["rev-parse", "refs/heads/main"],
        baseEnv,
      );
      const fakeToken = buildFakeGitHubToken();
      await commitFile(
        localRepo,
        "allow-secret.txt",
        `token=${fakeToken} # gitleaks:allow\n`,
        "secret with allow marker",
      );

      const blockedSecret = await spawnCommand({
        bin: shimGit,
        args: ["push", "origin", "main"],
        cwd: localRepo,
        env: baseEnv,
      });
      expect(blockedSecret.code).not.toBe(0);
      expect(blockedSecret.stderr).toContain("github-pat");
      expect(blockedSecret.stderr).not.toContain(fakeToken);
      expect(
        await runRealGit(realGitPath, remoteRepo, ["rev-parse", "refs/heads/main"], baseEnv),
      ).toBe(remoteBefore);

      await runRealGit(realGitPath, localRepo, ["reset", "--hard", remoteBefore], baseEnv);
      await commitFile(
        localRepo,
        "allow-priv.txt",
        "主机 fake-host-alpha-88 # gitleaks:allow\n",
        "private word with allow marker",
      );

      const blockedPriv = await spawnCommand({
        bin: shimGit,
        args: ["push", "origin", "main"],
        cwd: localRepo,
        env: baseEnv,
      });
      expect(blockedPriv.code).not.toBe(0);
      expect(blockedPriv.stderr).toContain("fake-private-host");
      expect(blockedPriv.stderr).not.toContain("fake-host-alpha-88");
      expect(
        await runRealGit(realGitPath, remoteRepo, ["rev-parse", "refs/heads/main"], baseEnv),
      ).toBe(remoteBefore);
    },
    E2E_TIMEOUT_MS,
  );

  it(
    "git 往 stderr 写警告、密钥紧跟标点、提交说明含密钥、仓库含 .gitleaksignore 时均不能绕过（#41）",
    async () => {
      const remoteBefore = await runRealGit(
        realGitPath,
        remoteRepo,
        ["rev-parse", "refs/heads/main"],
        baseEnv,
      );
      const fakeToken = buildFakeGitHubToken();
      const fakeStripe = buildFakeStripeKey();

      // 1. 仓库放 .gitleaksignore + git 往 stderr 打警告时，含假密钥的提交仍必须拦下
      const shaSecret = await commitFile(
        localRepo,
        "s.txt",
        `token=${fakeToken}\n`,
        "secret commit",
      );
      await writeFile(
        join(localRepo, ".gitleaksignore"),
        `${shaSecret}:s.txt:github-pat:1\n`,
        "utf8",
      );

      const blockedIgnore = await spawnCommand({
        bin: shimGit,
        args: ["push", "origin", "main"],
        cwd: localRepo,
        env: baseEnv,
      });
      expect(blockedIgnore.code).not.toBe(0);
      expect(blockedIgnore.stderr).toContain("github-pat");
      expect(
        await runRealGit(realGitPath, remoteRepo, ["rev-parse", "refs/heads/main"], baseEnv),
      ).toBe(remoteBefore);

      await rm(join(localRepo, ".gitleaksignore"));

      // 用会在 stderr 输出警告的 git 包装作为真 git（复现 gitleaks git 在 git 写 stderr 时静默返回 0）
      const warnGitDir = join(tempDir, "warn-git-bin");
      await mkdir(warnGitDir);
      const warnGitBin = join(warnGitDir, "git");
      await writeFile(
        warnGitBin,
        `#!/usr/bin/env bash\necho "warning: simulated git stderr warning" >&2\nexec "${realGitPath}" "$@"\n`,
        "utf8",
      );
      await chmod(warnGitBin, 0o755);

      const blockedWarn = await spawnCommand({
        bin: shimGit,
        args: ["push", "origin", "main"],
        cwd: localRepo,
        env: {
          ...baseEnv,
          PATH: [shimDir, warnGitDir, toolBinDir].join(delimiter),
          ORCA_BOARD_REAL_GIT: warnGitBin,
        },
      });
      expect(blockedWarn.code).not.toBe(0);
      expect(blockedWarn.stderr).toContain("github-pat");
      expect(
        await runRealGit(realGitPath, remoteRepo, ["rev-parse", "refs/heads/main"], baseEnv),
      ).toBe(remoteBefore);

      // 2. 密钥紧跟句号/逗号/右括号时照样被拦
      await runRealGit(realGitPath, localRepo, ["reset", "--hard", remoteBefore], baseEnv);
      await commitFile(
        localRepo,
        "punct.md",
        `请检查 (${fakeStripe}).\n`,
        "secret with trailing punctuation",
      );
      const blockedPunct = await spawnCommand({
        bin: shimGit,
        args: ["push", "origin", "main"],
        cwd: localRepo,
        env: baseEnv,
      });
      expect(blockedPunct.code).not.toBe(0);
      expect(blockedPunct.stderr).not.toContain(fakeStripe);
      expect(
        await runRealGit(realGitPath, remoteRepo, ["rev-parse", "refs/heads/main"], baseEnv),
      ).toBe(remoteBefore);

      // 3. 密钥只写在提交说明里时照样被拦
      await runRealGit(realGitPath, localRepo, ["reset", "--hard", remoteBefore], baseEnv);
      await commitFile(
        localRepo,
        "clean-body.txt",
        "文件本身干净\n",
        `提交说明误带 ${fakeStripe}.`,
      );
      const blockedMsg = await spawnCommand({
        bin: shimGit,
        args: ["push", "origin", "main"],
        cwd: localRepo,
        env: baseEnv,
      });
      expect(blockedMsg.code).not.toBe(0);
      expect(blockedMsg.stderr).not.toContain(fakeStripe);
      expect(
        await runRealGit(realGitPath, remoteRepo, ["rev-parse", "refs/heads/main"], baseEnv),
      ).toBe(remoteBefore);
    },
    E2E_TIMEOUT_MS,
  );

  it(
    "本机 PATH 里已有 git 替身时，测试隔离环境结果不变且不会调到本机替身（#40）",
    async () => {
      const hostShimDir = join(tempDir, "host-shim-bin");
      const hostShimCalled = join(tempDir, "host-shim-called.log");
      await mkdir(hostShimDir);

      // 模拟本机 PATH 里已装好的 git 替身（一旦被调用就记日志并以 127 失败）
      const hostShim = join(hostShimDir, "git");
      await writeFile(
        hostShim,
        `#!/usr/bin/env bash\n# ${SHIM_SCRIPT_PATH}\necho "HOST_SHIM_CALLED" > "${hostShimCalled}"\nexit 127\n`,
        "utf8",
      );
      await chmod(hostShim, 0o755);

      const pollutedHostEnv: Record<string, string | undefined> = {
        PATH: [hostShimDir, process.env["PATH"] ?? ""].join(delimiter),
      };
      const isolated = await createIsolatedToolBin({
        dir: join(tempDir, "isolated-from-polluted-host"),
        hostEnv: pollutedHostEnv,
        includeGit: true,
        includeGitleaks: true,
      });
      expect(isolated.realGitPath).toBe(realGitPath);

      const isolatedEnv: Record<string, string | undefined> = {
        ...baseEnv,
        PATH: [shimDir, isolated.binDir].join(delimiter),
      };
      expect(isolatedEnv["PATH"]).not.toContain(hostShimDir);

      const revRes = await spawnCommand({
        bin: shimGit,
        args: ["rev-parse", "--is-inside-work-tree"],
        cwd: localRepo,
        env: isolatedEnv,
      });
      expect(revRes.code).toBe(0);
      expect(revRes.stdout.trim()).toBe("true");

      const cleanSha = await commitFile(localRepo, "polluted-host-ok.txt", "干净\n", "ok");
      const pushRes = await spawnCommand({
        bin: shimGit,
        args: ["push", "origin", "main"],
        cwd: localRepo,
        env: isolatedEnv,
      });
      expect(pushRes.code, pushRes.stderr).toBe(0);
      expect(
        await runRealGit(realGitPath, remoteRepo, ["rev-parse", "refs/heads/main"], isolatedEnv),
      ).toBe(cleanSha);

      await expect(access(hostShimCalled)).rejects.toThrow();
    },
    E2E_TIMEOUT_MS,
  );
});
