import { access, mkdir, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { checkGhInvocation, createDefaultDeps } from "../../check-outbound-github.ts";
import {
  buildFakeGitHubToken,
  buildFakeStripeKey,
  commitTestFile,
  createIsolatedToolBin,
  runRealGit,
  spawnCommand,
  writeExecutableScript,
} from "../../testing/fixtures/guard-runner.ts";
import {
  OUTBOUND_GH_SCRIPT,
  createOutboundGhFixture,
  requireDeniedReason,
  type OutboundGhFixture,
} from "./outbound-gh-test-fixture.ts";

let fx: OutboundGhFixture;

beforeEach(async () => {
  fx = await createOutboundGhFixture();
});

afterEach(async () => {
  await fx.cleanup();
});

it(
  "同一行带 gitleaks:allow 的假密钥与假私人词照样被拦（#37）",
  async () => {
    const deps = fx.createTestDeps();
    const fakeToken = buildFakeGitHubToken();

    const secretReason = requireDeniedReason(
      await checkGhInvocation(
        ["issue", "create", "--title", "bug", "--body", `token=${fakeToken} # gitleaks:allow`],
        deps,
      ),
    );
    expect(secretReason).toContain("github-pat");
    expect(secretReason).not.toContain(fakeToken);

    const privReason = requireDeniedReason(
      await checkGhInvocation(
        ["pr", "comment", "1", "--body", "主机 fake-host-alpha-88 # gitleaks:allow"],
        deps,
      ),
    );
    expect(privReason).toContain("fake-private-host");
    expect(privReason).not.toContain("fake-host-alpha-88");
  },
);

it(
  "密钥紧跟标点、当前目录 .gitleaksignore 与跨行 curl-auth-header 规则均不能绕过（#41 / #51）",
  async () => {
    const fakeStripe = buildFakeStripeKey();
    const fakeToken = buildFakeGitHubToken();
    const deps = fx.createTestDeps();

    for (const body of [
      `请检查 ${fakeStripe}.`,
      `密钥列表：${fakeStripe}, 其余略`,
      `(${fakeStripe})`,
      `配置里写了${fakeStripe}。`,
      `（${fakeStripe}）`,
    ]) {
      const reason = requireDeniedReason(
        await checkGhInvocation(["issue", "comment", "1", "--body", body], deps),
        `应拦下：${body}`,
      );
      expect(reason).not.toContain(fakeStripe);
    }

    const repoWithIgnore = join(fx.tempDir, "with-ignore");
    await mkdir(repoWithIgnore);
    await writeFile(join(repoWithIgnore, ".gitleaksignore"), ":github-pat:1\n", "utf8");
    const ignoreRes = await spawnCommand({
      bin: process.execPath,
      args: [OUTBOUND_GH_SCRIPT, "issue", "comment", "1", "--body", `token=${fakeToken}`],
      cwd: repoWithIgnore,
      env: {
        PATH: fx.toolBinDir,
        HOME: fx.fakeHomeDir,
        ORCA_BOARD_GITLEAKS_BIN: fx.gitleaksPath,
        ORCA_BOARD_PRIVATE_GITLEAKS: fx.fakePrivateConfigPath,
      },
    });
    expect(ignoreRes.code).toBe(1);
    expect(ignoreRes.stderr).toContain("github-pat");
    expect(ignoreRes.stderr).not.toContain(fakeToken);

    const fakeBearer = ["mySuper", "SecretToken", "1234567890", "abcd"].join("");
    const multiLineCurl = [
      "curl https://example.com \\",
      "  -X POST \\",
      '  -H "Accept: application/json" \\',
      '  -H "User-Agent: test" \\',
      `  -H "Authorization: Bearer ${fakeBearer}"`,
    ].join("\n");
    const curlReason = requireDeniedReason(
      await checkGhInvocation(["issue", "comment", "1", "--body", multiLineCurl], deps),
      "5 行 curl-auth-header 不应因规整插行漏检",
    );
    expect(curlReason).toContain("curl-auth-header");
    expect(curlReason).not.toContain(fakeBearer);
  },
);

it(
  "本机 PATH 里已有 gh 替身时，测试隔离环境结果不变且不会调到本机替身（#40）",
  async () => {
    const hostShimDir = join(fx.tempDir, "host-shim-bin");
    const shimDir = join(fx.tempDir, "shim-bin");
    const realDir = join(fx.tempDir, "real-bin");
    const hostShimCalled = join(fx.tempDir, "host-shim-called.log");
    await mkdir(hostShimDir);
    await mkdir(shimDir);
    await mkdir(realDir);

    await writeExecutableScript(
      join(hostShimDir, "gh"),
      `#!/usr/bin/env bash\n# ${OUTBOUND_GH_SCRIPT}\necho "HOST_SHIM_CALLED" > "${hostShimCalled}"\nexit 127\n`,
    );
    const shimBin = join(shimDir, "gh");
    await writeExecutableScript(
      shimBin,
      `#!/usr/bin/env bash\nexec env ORCA_BOARD_GH_SHIM="$0" "${process.execPath}" "${OUTBOUND_GH_SCRIPT}" "$@"\n`,
    );
    await writeExecutableScript(join(realDir, "gh"), "#!/usr/bin/env bash\necho REAL_GH_OK\n");

    const isolated = await createIsolatedToolBin({
      dir: join(fx.tempDir, "isolated-from-polluted-host"),
      hostEnv: { PATH: [hostShimDir, process.env["PATH"] ?? ""].join(delimiter) },
      includeGitleaks: true,
    });
    const env: Record<string, string | undefined> = {
      PATH: [shimDir, realDir, isolated.binDir].join(delimiter),
      HOME: fx.fakeHomeDir,
      ORCA_BOARD_REAL_GH: join(realDir, "gh"),
      ORCA_BOARD_GITLEAKS_BIN: isolated.gitleaksPath ?? fx.gitleaksPath,
      ORCA_BOARD_PRIVATE_GITLEAKS: fx.fakePrivateConfigPath,
    };
    expect(env["PATH"]).not.toContain(hostShimDir);

    const viewRes = await spawnCommand({ bin: shimBin, args: ["issue", "view", "23"], cwd: fx.tempDir, env });
    expect(viewRes.code).toBe(0);
    expect(viewRes.stdout.trim()).toBe("REAL_GH_OK");

    const blockedRes = await spawnCommand({
      bin: shimBin,
      args: ["issue", "comment", "23", "--body", "含 fake-host-alpha-88"],
      cwd: fx.tempDir,
      env,
    });
    expect(blockedRes.code).toBe(1);
    expect(blockedRes.stderr).toContain("fake-private-host");
    await expect(access(hostShimCalled)).rejects.toThrow();
  },
);

it(
  "拦下 #51 第 9 条：-h 混用、连写短参数、gh api 网址与 -H、gh release upload",
  async () => {
    const fakeToken = buildFakeGitHubToken();
    const deps = fx.createTestDeps();
    const secretFile = join(fx.tempDir, "cluster-secret.md");
    await writeFile(secretFile, `token=${fakeToken}\n`, "utf8");
    const cleanAsset = join(fx.tempDir, "clean-asset.txt");
    await writeFile(cleanAsset, "干净文件\n", "utf8");

    const blockedCases: ReadonlyArray<readonly string[]> = [
      ["issue", "create", "-t", "-h", "-b", `token=${fakeToken}`],
      ["issue", "create", "-t", "x", "-h", "-b", `token=${fakeToken}`],
      ["pr", "create", "-t", "x", `-dbtoken=${fakeToken}`],
      ["pr", "create", "-t", "x", `-dF${secretFile}`],
      ["api", `repos/o/r/issues?body=${fakeToken}`],
      ["api", "repos/o/r/issues", "-H", `X-Token: ${fakeToken}`],
      ["release", "upload", "v1.0.0", secretFile],
      ["release", "upload", "v1.0.0", `${cleanAsset}#含 fake-host-alpha-88`],
    ];
    for (const args of blockedCases) {
      expect((await checkGhInvocation(args, deps)).action, `应拦：${args.join(" ")}`).toBe("deny");
    }
  },
);

async function setupFillRepo(fakeToken: string): Promise<{
  readonly repoDir: string;
  readonly realGitPath: string;
  readonly binDir: string;
  readonly gitEnv: Record<string, string | undefined>;
}> {
  const fillTools = await createIsolatedToolBin({
    dir: join(fx.tempDir, "fill-tool-bin"),
    hostEnv: process.env,
    includeGit: true,
    includeGitleaks: true,
  });
  if (fillTools.realGitPath === null) {
    throw new Error("测试环境未找到真 git");
  }
  const repoDir = join(fx.tempDir, "fill-repo");
  await mkdir(repoDir);
  const gitEnv: Record<string, string | undefined> = {
    PATH: fillTools.binDir,
    HOME: fx.fakeHomeDir,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  };
  await runRealGit(fillTools.realGitPath, repoDir, ["init", "-q", "-b", "main"], gitEnv);
  await commitTestFile({
    realGitPath: fillTools.realGitPath,
    repoDir,
    env: gitEnv,
    fileName: "a.txt",
    content: "init\n",
    message: "clean init",
  });
  await runRealGit(fillTools.realGitPath, repoDir, ["checkout", "-q", "-b", "feat"], gitEnv);
  await commitTestFile({
    realGitPath: fillTools.realGitPath,
    repoDir,
    env: gitEnv,
    fileName: "b.txt",
    content: "clean body\n",
    message: `feat: 带假密钥 ${fakeToken}`,
  });
  return { repoDir, realGitPath: fillTools.realGitPath, binDir: fillTools.binDir, gitEnv };
}

it(
  "gh pr create --fill / -df 读取本地分支提交说明：含假密钥拦下、干净提交放行（#51 第 9 条）",
  async () => {
    const { repoDir, realGitPath, binDir, gitEnv } = await setupFillRepo(buildFakeGitHubToken());
    const fillDeps = createDefaultDeps({
      env: {
        PATH: binDir,
        HOME: fx.fakeHomeDir,
        ORCA_BOARD_REAL_GIT: realGitPath,
        ORCA_BOARD_GITLEAKS_BIN: fx.gitleaksPath,
        ORCA_BOARD_PRIVATE_GITLEAKS: fx.fakePrivateConfigPath,
      },
      homeDir: fx.fakeHomeDir,
      cwd: repoDir,
      stdinIsTTY: true,
    });
    expect((await checkGhInvocation(["pr", "create", "--fill"], fillDeps)).action).toBe("deny");
    expect((await checkGhInvocation(["pr", "create", "-df"], fillDeps)).action).toBe("deny");

    await runRealGit(realGitPath, repoDir, ["checkout", "-q", "-b", "feat-clean", "main"], gitEnv);
    await commitTestFile({
      realGitPath,
      repoDir,
      env: gitEnv,
      fileName: "c.txt",
      content: "ok\n",
      message: "clean feat",
    });
    expect(
      (await checkGhInvocation(["pr", "create", "--fill", "--base", "main"], fillDeps)).action,
    ).toBe("allow");
  },
);

it("审查回归：真 gitleaks 拦下 gh api -if、gist -pd、pr review -r -b 与 --attach，并放行 gh auth token", async () => {
  const fakeToken = buildFakeGitHubToken();
  const deps = fx.createTestDeps();
  const secretFile = join(fx.tempDir, "attach-secret.txt");
  const cleanFile = join(fx.tempDir, "clean-file.txt");
  await writeFile(secretFile, `token=${fakeToken}\n`, "utf8");
  await writeFile(cleanFile, "clean content\n", "utf8");

  const blockedCases: ReadonlyArray<readonly string[]> = [
    ["api", "-if", `body=token=${fakeToken}`, "repos/o/r/issues/1/comments"],
    ["gist", "create", `-pdtoken=${fakeToken}`, cleanFile],
    ["pr", "review", "167", "-r", "-b", `token=${fakeToken}`],
    ["issue", "comment", "12", "--attach", `${secretFile}#normal`],
    ["issue", "comment", "12", "--attach", `${cleanFile}#含 fake-host-alpha-88`],
  ];
  for (const args of blockedCases) {
    expect((await checkGhInvocation(args, deps)).action, `应拦：gh ${args.join(" ")}`).toBe("deny");
  }

  expect((await checkGhInvocation(["auth", "token"], deps)).action).toBe("allow");
});
