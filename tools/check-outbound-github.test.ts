import { access, chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  analyzeGhArgs,
  checkGhInvocation,
  createDefaultDeps,
  findRealGhBinary,
  resolvePrivateConfigPath,
  runGhWrapper,
  type GuardDeps,
} from "./check-outbound-github.ts";
import {
  buildFakeGitHubToken,
  buildFakePrivateConfigToml,
  buildFakeStripeKey,
  createIsolatedToolBin,
  spawnCommand,
} from "./guard-test-helpers.ts";

const SCRIPT_PATH = resolve(import.meta.dirname, "check-outbound-github.ts");
const E2E_TIMEOUT_MS = 30_000;

describe("gh 参数识别与待查内容提取", () => {
  it("非发文字命令、只读命令与帮助命令一律不拦", () => {
    const nonOutbound: ReadonlyArray<readonly string[]> = [
      [],
      ["issue", "view", "23", "--comments"],
      ["pr", "list", "--state", "open"],
      ["pr", "checks", "12"],
      ["issue", "close", "23"],
      ["pr", "merge", "12", "--squash"],
      ["release", "view", "v1.0.0"],
      ["api", "repos/org/repo/issues"],
      ["api", "-X", "GET", "repos/org/repo/issues", "-f", "per_page=10"],
      ["issue", "create", "--help"],
      ["help", "issue"],
      ["--version"],
    ];

    for (const args of nonOutbound) {
      const plan = analyzeGhArgs(args);
      expect(plan.isOutbound, `不应拦：gh ${args.join(" ")}`).toBe(false);
    }
  });

  it("准确识别发文字命令并提取内联字段、引用文件与标准输入标记", () => {
    const issueCreate = analyzeGhArgs([
      "-R",
      "org/repo",
      "issue",
      "create",
      "-t",
      "标题",
      "--body=正文",
      "--body-file",
      "./extra.md",
    ]);
    expect(issueCreate.isOutbound).toBe(true);
    expect(issueCreate.inlineTexts).toEqual([
      { label: "--title", text: "标题" },
      { label: "--body", text: "正文" },
    ]);
    expect(issueCreate.fileRefs).toEqual([
      { label: "--body-file", pathText: "./extra.md" },
    ]);

    const prReview = analyzeGhArgs([
      "pr",
      "review",
      "5",
      "--comment",
      "-dF",
      "review.md",
    ]);
    expect(prReview.isOutbound).toBe(true);
    expect(prReview.fileRefs).toEqual([
      { label: "--body-file", pathText: "review.md" },
    ]);

    const issueCloseWithComment = analyzeGhArgs([
      "issue",
      "close",
      "23",
      "-c",
      "关闭说明",
    ]);
    expect(issueCloseWithComment.isOutbound).toBe(true);
    expect(issueCloseWithComment.inlineTexts).toEqual([
      { label: "--comment", text: "关闭说明" },
    ]);

    const prMergeWithBody = analyzeGhArgs([
      "pr",
      "merge",
      "12",
      "-b",
      "合并说明",
    ]);
    expect(prMergeWithBody.isOutbound).toBe(true);
    expect(prMergeWithBody.inlineTexts).toEqual([
      { label: "--body", text: "合并说明" },
    ]);

    const releaseCreate = analyzeGhArgs([
      "release",
      "create",
      "v1.0.0",
      "--notes",
      "发布说明",
      "--notes-file=notes.md",
    ]);
    expect(releaseCreate.isOutbound).toBe(true);
    expect(releaseCreate.inlineTexts).toEqual([
      { label: "--notes", text: "发布说明" },
    ]);
    expect(releaseCreate.fileRefs).toEqual([
      { label: "--notes-file", pathText: "notes.md" },
    ]);

    const apiWrite = analyzeGhArgs([
      "api",
      "repos/o/r/issues/1/comments",
      "-f",
      "title=hello",
      "-F",
      "body=@comment.md",
      "--input",
      "-",
    ]);
    expect(apiWrite.isOutbound).toBe(true);
    expect(apiWrite.inlineTexts).toEqual([
      { label: "endpoint", text: "repos/o/r/issues/1/comments" },
      { label: "--raw-field", text: "title=hello" },
    ]);
    expect(apiWrite.fileRefs).toEqual([
      { label: "-F @文件", pathText: "comment.md" },
    ]);
    expect(apiWrite.readsStdin).toBe(true);

    // 交互式 gist create（TTY 且无文件）不主动吃掉 stdin；管道模式下才读 stdin
    expect(analyzeGhArgs(["gist", "create"], true).readsStdin).toBe(false);
    expect(analyzeGhArgs(["gist", "create"], false).readsStdin).toBe(true);
    expect(
      analyzeGhArgs(["gist", "edit", "abc123", "--add", "a.txt"]).fileRefs,
    ).toEqual([{ label: "--add", pathText: "a.txt" }]);

    // #51 第 9 条：-h 作为参数值或与正文参数同用不放行；连写短参数；gh api 网址与 -H；gh release upload / create 附件
    const helpAsTitle = analyzeGhArgs(["issue", "create", "-t", "-h", "-b", "密文"]);
    expect(helpAsTitle.isOutbound).toBe(true);
    expect(helpAsTitle.inlineTexts).toEqual([
      { label: "--title", text: "-h" },
      { label: "--body", text: "密文" },
    ]);

    const helpWithBody = analyzeGhArgs(["issue", "create", "-t", "x", "-h", "-b", "密文"]);
    expect(helpWithBody.isOutbound).toBe(true);
    expect(helpWithBody.inlineTexts).toContainEqual({ label: "--body", text: "密文" });

    const helpFalse = analyzeGhArgs(["issue", "create", "-t", "x", "--help=false", "-b", "密文"]);
    expect(helpFalse.isOutbound).toBe(true);

    const clusterInline = analyzeGhArgs(["pr", "create", "-t", "x", "-db密文内容"]);
    expect(clusterInline.isOutbound).toBe(true);
    expect(clusterInline.inlineTexts).toContainEqual({ label: "--body", text: "密文内容" });

    const clusterFile = analyzeGhArgs(["pr", "create", "-t", "x", "-dF./secret.md"]);
    expect(clusterFile.isOutbound).toBe(true);
    expect(clusterFile.fileRefs).toContainEqual({ label: "--body-file", pathText: "./secret.md" });

    const apiQuery = analyzeGhArgs(["api", "repos/o/r/issues?q=secret"]);
    expect(apiQuery.isOutbound).toBe(true);
    expect(apiQuery.inlineTexts).toContainEqual({
      label: "endpoint",
      text: "repos/o/r/issues?q=secret",
    });

    const apiHeader = analyzeGhArgs(["api", "repos/o/r/issues", "-H", "X-Custom: secret"]);
    expect(apiHeader.isOutbound).toBe(true);
    expect(apiHeader.inlineTexts).toContainEqual({
      label: "--header",
      text: "X-Custom: secret",
    });

    const releaseUpload = analyzeGhArgs([
      "release",
      "upload",
      "v1.0.0",
      "asset.txt#带说明标签",
    ]);
    expect(releaseUpload.isOutbound).toBe(true);
    expect(releaseUpload.fileRefs).toEqual([{ label: "release 附件", pathText: "asset.txt" }]);
    expect(releaseUpload.inlineTexts).toEqual([
      { label: "release 附件标签", text: "带说明标签" },
    ]);

    const releaseCreateWithAsset = analyzeGhArgs([
      "release",
      "create",
      "v1.0.0",
      "dist.txt",
      "--notes",
      "说明",
    ]);
    expect(releaseCreateWithAsset.fileRefs).toContainEqual({
      label: "release 附件",
      pathText: "dist.txt",
    });
  });

  it("resolvePrivateConfigPath 遵循 ORCA_BOARD_PRIVATE_GITLEAKS 优先、否则默认路径", () => {
    expect(
      resolvePrivateConfigPath(
        { ORCA_BOARD_PRIVATE_GITLEAKS: "/custom/priv.toml" },
        "/fake/home",
      ),
    ).toBe("/custom/priv.toml");
    expect(
      resolvePrivateConfigPath(
        { ORCA_BOARD_PRIVATE_GITLEAKS: "   " },
        "/fake/home",
      ),
    ).toBe("/fake/home/.config/orca-board/gitleaks-private.toml");
    expect(resolvePrivateConfigPath({}, "/fake/home")).toBe(
      "/fake/home/.config/orca-board/gitleaks-private.toml",
    );
  });
});

describe("找真 gh、防自递归与透传行为", () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "orca-gh-find-"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it("在 PATH 中跳过替身启动脚本和符号链接，找到后面的真 gh，且支持 ORCA_BOARD_REAL_GH", async () => {
    const shimDir = join(tempDir, "shim-bin");
    const linkDir = join(tempDir, "link-bin");
    const realDir = join(tempDir, "real-bin");
    await mkdir(shimDir);
    await mkdir(linkDir);
    await mkdir(realDir);

    const shimBin = join(shimDir, "gh");
    await writeFile(
      shimBin,
      `#!/usr/bin/env bash\nexec node "${SCRIPT_PATH}" "$@"\n`,
      "utf8",
    );
    await chmod(shimBin, 0o755);

    const linkBin = join(linkDir, "gh");
    await symlink(SCRIPT_PATH, linkBin);

    const realBin = join(realDir, "gh");
    await writeFile(realBin, "#!/usr/bin/env bash\necho real-gh\n", "utf8");
    await chmod(realBin, 0o755);

    const pathEnv = [shimDir, linkDir, realDir].join(delimiter);

    // 即使没设 ORCA_BOARD_GH_SHIM 也能跳过引用本脚本的启动文件和符号链接
    expect(
      await findRealGhBinary({ env: { PATH: pathEnv } }),
    ).toBe(realBin);

    // 显式传 ORCA_BOARD_GH_SHIM 时同样跳过
    expect(
      await findRealGhBinary({
        env: { PATH: pathEnv, ORCA_BOARD_GH_SHIM: shimBin },
      }),
    ).toBe(realBin);

    // ORCA_BOARD_REAL_GH 直接指定有效真 gh 时优先使用；若误指替身则返回 null
    expect(
      await findRealGhBinary({
        env: { PATH: "", ORCA_BOARD_REAL_GH: realBin },
      }),
    ).toBe(realBin);
    expect(
      await findRealGhBinary({
        env: { PATH: "", ORCA_BOARD_REAL_GH: shimBin },
      }),
    ).toBeNull();
  });

  it("交互式发文字不吃掉终端输入，且递归深度超限时中止不调真 gh", async () => {
    let readStdinCalled = false;
    let execCalledWith: {
      readonly binary: string;
      readonly args: readonly string[];
      readonly stdinBytes: Buffer | null;
    } | null = null;

    const baseDeps: GuardDeps = {
      env: {},
      homeDir: tempDir,
      cwd: tempDir,
      stdinIsTTY: true,
      readStdinBytes: () => {
        readStdinCalled = true;
        return Promise.resolve(Buffer.from("should-not-read"));
      },
      readFileBytes: () => Promise.reject(new Error("unexpected")),
      checkPrivateConfigReadable: () => Promise.resolve(null),
      runGitleaksStdin: () => Promise.resolve({ kind: "clean" }),
      findRealGh: () => Promise.resolve("/usr/bin/gh"),
      execRealGh: (params) => {
        execCalledWith = params;
        return Promise.resolve({ exitCode: 0, signal: null });
      },
    };

    const code = await runGhWrapper(["issue", "create"], baseDeps);
    expect(code).toBe(0);
    expect(readStdinCalled).toBe(false);
    expect(execCalledWith).toEqual({
      binary: "/usr/bin/gh",
      args: ["issue", "create"],
      stdinBytes: null,
    });

    // 递归深度超限直接报错退出，不再调用真 gh
    let stderrOut = "";
    execCalledWith = null;
    const loopCode = await runGhWrapper(
      ["issue", "view", "23"],
      { ...baseDeps, env: { ORCA_BOARD_GH_DEPTH: "4" } },
      (t) => {
        stderrOut += t;
      },
    );
    expect(loopCode).toBe(1);
    expect(stderrOut).toContain("递归");
    expect(execCalledWith).toBeNull();
  });
});

describe("真实 gitleaks 端到端防泄露检查（使用假密钥与临时假私人词配置）", () => {
  let tempDir: string;
  let fakeHomeDir: string;
  let fakePrivateConfigPath: string;
  let toolBinDir: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "orca-outbound-e2e-"));
    fakeHomeDir = join(tempDir, "fake-home");
    fakePrivateConfigPath = join(tempDir, "fake-gitleaks-private.toml");
    await writeFile(fakePrivateConfigPath, buildFakePrivateConfigToml(), "utf8");
    const tools = await createIsolatedToolBin({
      dir: join(tempDir, "tool-bin"),
      hostEnv: process.env,
      includeGitleaks: true,
    });
    toolBinDir = tools.binDir;
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  function createTestDeps(overrides?: {
    readonly privateConfigPath?: string | null;
    readonly gitleaksBin?: string;
    readonly stdinText?: string;
    readonly cwd?: string;
  }): GuardDeps {
    const env: Record<string, string | undefined> = {
      PATH: toolBinDir,
      HOME: fakeHomeDir,
    };
    if (overrides?.privateConfigPath !== null) {
      env["ORCA_BOARD_PRIVATE_GITLEAKS"] =
        overrides?.privateConfigPath ?? fakePrivateConfigPath;
    }
    const base = createDefaultDeps({
      env,
      homeDir: fakeHomeDir,
      cwd: overrides?.cwd ?? tempDir,
      stdinIsTTY: overrides?.stdinText === undefined,
      ...(overrides?.gitleaksBin !== undefined
        ? { gitleaksBin: overrides.gitleaksBin }
        : {}),
    });
    if (overrides?.stdinText === undefined) {
      return base;
    }
    const stdinBuf = Buffer.from(overrides.stdinText, "utf8");
    return {
      ...base,
      readStdinBytes: () => Promise.resolve(stdinBuf),
    };
  }

  it(
    "干净正文（内联、引用文件、gh api、标准输入 -）全部放行，非发文字命令直接放行",
    async () => {
      const cleanFile = join(tempDir, "clean.md");
      await writeFile(cleanFile, "这是一段干净的正文说明。\n", "utf8");

      const deps = createTestDeps({ stdinText: "来自标准输入的干净正文\n" });

      const cases: ReadonlyArray<readonly string[]> = [
        ["issue", "view", "23"],
        ["issue", "create", "--title", "功能说明", "--body", "干净正文"],
        ["issue", "comment", "23", "--body-file", cleanFile],
        ["api", "repos/org/repo/issues/1/comments", "-F", `body=@${cleanFile}`],
        ["pr", "comment", "1", "--body-file", "-"],
      ];

      for (const args of cases) {
        const result = await checkGhInvocation(args, deps);
        expect(result.action, `应放行：gh ${args.join(" ")}`).toBe("allow");
      }

      const stdinRes = await checkGhInvocation(
        ["pr", "comment", "1", "--body-file", "-"],
        deps,
      );
      expect(stdinRes).toEqual({
        action: "allow",
        stdinBytes: Buffer.from("来自标准输入的干净正文\n", "utf8"),
      });
    },
    E2E_TIMEOUT_MS,
  );

  it(
    "正文带假密钥或假私人词时被拦，报告规则并打码，不回显原值",
    async () => {
      const deps = createTestDeps();
      const fakeToken = buildFakeGitHubToken();

      const secretRes = await checkGhInvocation(
        ["issue", "create", "--title", "bug", "--body", `token=${fakeToken}`],
        deps,
      );
      expect(secretRes.action).toBe("deny");
      if (secretRes.action === "deny") {
        expect(secretRes.reason).toContain("github-pat");
        expect(secretRes.reason).toContain("默认密钥规则");
        expect(secretRes.reason).toContain("已打码");
        expect(secretRes.reason).not.toContain(fakeToken);
      }

      const privRes = await checkGhInvocation(
        [
          "pr",
          "create",
          "--title",
          "feat",
          "--body",
          "部署在 fake-host-alpha-88 上测试通过",
        ],
        deps,
      );
      expect(privRes.action).toBe("deny");
      if (privRes.action === "deny") {
        expect(privRes.reason).toContain("fake-private-host");
        expect(privRes.reason).toContain("本机私人词规则");
        expect(privRes.reason).not.toContain("fake-host-alpha-88");
      }
    },
    E2E_TIMEOUT_MS,
  );

  it(
    "--body-file、-F、--input、@文件、标准输入 - 里带假密钥或假私人词以及文件缺失时均被拦",
    async () => {
      const fakeToken = buildFakeGitHubToken();
      const secretFile = join(tempDir, "secret.md");
      await writeFile(secretFile, `第一行正常\n第二行：${fakeToken}\n`, "utf8");

      const privateFile = join(tempDir, "private.md");
      await writeFile(
        privateFile,
        "这里包含 fake-private-codename-xyz99 词条\n",
        "utf8",
      );

      const deps = createTestDeps();

      const r1 = await checkGhInvocation(
        ["issue", "create", "--title", "t", "--body-file", "secret.md"],
        deps,
      );
      expect(r1.action).toBe("deny");
      if (r1.action === "deny") {
        expect(r1.reason).toContain("github-pat");
        expect(r1.reason).toContain("secret.md");
        expect(r1.reason).toContain("第 2 行");
        expect(r1.reason).not.toContain(fakeToken);
      }

      const r2 = await checkGhInvocation(
        ["pr", "comment", "10", "-F", "private.md"],
        deps,
      );
      expect(r2.action).toBe("deny");
      if (r2.action === "deny") {
        expect(r2.reason).toContain("fake-private-codename");
        expect(r2.reason).toContain("private.md");
        expect(r2.reason).not.toContain("fake-private-codename-xyz99");
      }

      const r3 = await checkGhInvocation(
        ["api", "repos/o/r/issues/1/comments", "--input", "private.md"],
        deps,
      );
      expect(r3.action).toBe("deny");
      if (r3.action === "deny") {
        expect(r3.reason).toContain("fake-private-codename");
      }

      const r4 = await checkGhInvocation(
        ["api", "repos/o/r/issues/1/comments", "-F", "body=@secret.md"],
        deps,
      );
      expect(r4.action).toBe("deny");
      if (r4.action === "deny") {
        expect(r4.reason).toContain("github-pat");
      }

      const r5 = await checkGhInvocation(
        ["issue", "comment", "23", "--body-file", "-"],
        createTestDeps({ stdinText: `标准输入里的 ${fakeToken}\n` }),
      );
      expect(r5.action).toBe("deny");
      if (r5.action === "deny") {
        expect(r5.reason).toContain("github-pat");
        expect(r5.reason).toContain("标准输入 (-)");
      }

      const r6 = await checkGhInvocation(
        ["issue", "create", "--title", "t", "--body-file", "missing.md"],
        deps,
      );
      expect(r6.action).toBe("deny");
      if (r6.action === "deny") {
        expect(r6.reason).toContain("无法读取引用文件");
      }
    },
    E2E_TIMEOUT_MS,
  );

  it(
    "缺 gitleaks 或缺私人词配置时：发文字命令被拦，别的命令放行",
    async () => {
      const noGitleaksDeps = createTestDeps({
        gitleaksBin: join(tempDir, "no-such-gitleaks"),
      });
      expect(
        await checkGhInvocation(["issue", "view", "23"], noGitleaksDeps),
      ).toEqual({ action: "allow", stdinBytes: null });

      const blockedNoBin = await checkGhInvocation(
        ["issue", "comment", "23", "--body", "干净正文"],
        noGitleaksDeps,
      );
      expect(blockedNoBin.action).toBe("deny");
      if (blockedNoBin.action === "deny") {
        expect(blockedNoBin.reason).toContain("未找到 gitleaks");
      }

      const noPrivDeps = createTestDeps({ privateConfigPath: null });
      expect(await checkGhInvocation(["pr", "list"], noPrivDeps)).toEqual({
        action: "allow",
        stdinBytes: null,
      });

      const blockedNoPriv = await checkGhInvocation(
        ["pr", "create", "--title", "t", "--body", "干净正文"],
        noPrivDeps,
      );
      expect(blockedNoPriv.action).toBe("deny");
      if (blockedNoPriv.action === "deny") {
        expect(blockedNoPriv.reason).toContain("缺本机私人词配置");
      }
    },
    E2E_TIMEOUT_MS,
  );

  it(
    "通过替身启动脚本端到端运行：真 gh 透传输出/退出码/标准输入，命中时拦下且不调真 gh",
    async () => {
      const shimDir = join(tempDir, "shim-bin");
      const realDir = join(tempDir, "real-bin");
      const recordFile = join(tempDir, "real-gh-calls.log");
      await mkdir(shimDir);
      await mkdir(realDir);

      // 启动脚本（模拟 ~/.local/bin/gh）
      const shimBin = join(shimDir, "gh");
      await writeFile(
        shimBin,
        `#!/usr/bin/env bash\nexec env ORCA_BOARD_GH_SHIM="$0" "${process.execPath}" "${SCRIPT_PATH}" "$@"\n`,
        "utf8",
      );
      await chmod(shimBin, 0o755);

      // 假「真 gh」：把参数和标准输入记录下来，并回传可验证的输出和退出码
      const realBin = join(realDir, "gh");
      await writeFile(
        realBin,
        [
          "#!/usr/bin/env bash",
          `printf 'ARGS:%s\\n' "$*" >> "${recordFile}"`,
          'if [ "$1" = "issue" ] && [ "$2" = "view" ]; then',
          '  echo "VIEW_OK"',
          "  exit 7",
          "fi",
          'if [ "$1" = "pr" ] && [ "$2" = "comment" ]; then',
          '  body=$(cat)',
          '  printf "STDIN:%s\\n" "$body"',
          "  exit 0",
          "fi",
          "exit 0",
          "",
        ].join("\n"),
        "utf8",
      );
      await chmod(realBin, 0o755);

      const env: Record<string, string | undefined> = {
        PATH: [shimDir, realDir, toolBinDir].join(delimiter),
        HOME: fakeHomeDir,
        ORCA_BOARD_PRIVATE_GITLEAKS: fakePrivateConfigPath,
      };

      // 1. 非发文字命令：原样透传输出与非零退出码
      const viewRes = await spawnCommand({
        bin: shimBin,
        args: ["issue", "view", "23"],
        cwd: tempDir,
        env,
      });
      expect(viewRes.code).toBe(7);
      expect(viewRes.stdout.trim()).toBe("VIEW_OK");

      // 2. 干净的 --body-file -：查完把标准输入原样转交给真 gh
      const cleanPipe = await spawnCommand({
        bin: shimBin,
        args: ["pr", "comment", "9", "--body-file", "-"],
        cwd: tempDir,
        env,
        stdin: "干净的管道正文",
      });
      expect(cleanPipe.code).toBe(0);
      expect(cleanPipe.stdout.trim()).toBe("STDIN:干净的管道正文");

      const callsBeforeBlock = (await readFile(recordFile, "utf8"))
        .trim()
        .split("\n").length;

      // 3. 带假私人词：替身拦下，返回非 0，且真 gh 没被调用
      const blocked = await spawnCommand({
        bin: shimBin,
        args: [
          "issue",
          "comment",
          "23",
          "--body",
          "含 fake-private-codename-xyz99",
        ],
        cwd: tempDir,
        env,
      });
      expect(blocked.code).toBe(1);
      expect(blocked.stderr).toContain("fake-private-codename");
      expect(blocked.stderr).not.toContain("fake-private-codename-xyz99");

      const callsAfterBlock = (await readFile(recordFile, "utf8"))
        .trim()
        .split("\n").length;
      expect(callsAfterBlock).toBe(callsBeforeBlock);
    },
    E2E_TIMEOUT_MS,
  );

  it(
    "同一行带 gitleaks:allow 的假密钥与假私人词照样被拦（#37）",
    async () => {
      const deps = createTestDeps();
      const fakeToken = buildFakeGitHubToken();

      const secretRes = await checkGhInvocation(
        [
          "issue",
          "create",
          "--title",
          "bug",
          "--body",
          `token=${fakeToken} # gitleaks:allow`,
        ],
        deps,
      );
      expect(secretRes.action).toBe("deny");
      if (secretRes.action === "deny") {
        expect(secretRes.reason).toContain("github-pat");
        expect(secretRes.reason).not.toContain(fakeToken);
      }

      const privRes = await checkGhInvocation(
        [
          "pr",
          "comment",
          "1",
          "--body",
          "主机 fake-host-alpha-88 # gitleaks:allow",
        ],
        deps,
      );
      expect(privRes.action).toBe("deny");
      if (privRes.action === "deny") {
        expect(privRes.reason).toContain("fake-private-host");
        expect(privRes.reason).not.toContain("fake-host-alpha-88");
      }
    },
    E2E_TIMEOUT_MS,
  );

  it(
    "密钥紧跟句号、逗号、右括号或中文标点时照样被拦，且当前目录的 .gitleaksignore 不生效（#41）",
    async () => {
      const fakeStripe = buildFakeStripeKey();
      const fakeToken = buildFakeGitHubToken();
      const deps = createTestDeps();

      for (const body of [
        `请检查 ${fakeStripe}.`,
        `密钥列表：${fakeStripe}, 其余略`,
        `(${fakeStripe})`,
        `配置里写了${fakeStripe}。`,
        `（${fakeStripe}）`,
      ]) {
        const res = await checkGhInvocation(
          ["issue", "comment", "1", "--body", body],
          deps,
        );
        expect(res.action, `应拦下：${body}`).toBe("deny");
        if (res.action === "deny") {
          expect(res.reason).not.toContain(fakeStripe);
        }
      }

      // 在当前目录放 .gitleaksignore 试图放行 stdin 里的假密钥，必须无效
      const repoWithIgnore = join(tempDir, "with-ignore");
      await mkdir(repoWithIgnore);
      await writeFile(
        join(repoWithIgnore, ".gitleaksignore"),
        ":github-pat:1\n",
        "utf8",
      );
      const ignoreRes = await spawnCommand({
        bin: process.execPath,
        args: [
          SCRIPT_PATH,
          "issue",
          "comment",
          "1",
          "--body",
          `token=${fakeToken}`,
        ],
        cwd: repoWithIgnore,
        env: {
          PATH: toolBinDir,
          HOME: fakeHomeDir,
          ORCA_BOARD_PRIVATE_GITLEAKS: fakePrivateConfigPath,
        },
      });
      expect(ignoreRes.code).toBe(1);
      expect(ignoreRes.stderr).toContain("github-pat");
      expect(ignoreRes.stderr).not.toContain(fakeToken);

      // 多行跨行规则（如 curl-auth-header 限 5 行）不得因标点规整插入行而拉长行距漏检（#51 复查第 1 条）
      const fakeBearer = ["mySuper", "SecretToken", "1234567890", "abcd"].join("");
      const multiLineCurl = [
        "curl https://example.com \\",
        "  -X POST \\",
        '  -H "Accept: application/json" \\',
        '  -H "User-Agent: test" \\',
        `  -H "Authorization: Bearer ${fakeBearer}"`,
      ].join("\n");
      const curlRes = await checkGhInvocation(
        ["issue", "comment", "1", "--body", multiLineCurl],
        deps,
      );
      expect(curlRes.action, "5 行 curl-auth-header 不应因规整插行漏检").toBe("deny");
      if (curlRes.action === "deny") {
        expect(curlRes.reason).toContain("curl-auth-header");
        expect(curlRes.reason).not.toContain(fakeBearer);
      }
    },
    E2E_TIMEOUT_MS,
  );

  it(
    "本机 PATH 里已有 gh 替身时，测试隔离环境结果不变且不会调到本机替身（#40）",
    async () => {
      const hostShimDir = join(tempDir, "host-shim-bin");
      const shimDir = join(tempDir, "shim-bin");
      const realDir = join(tempDir, "real-bin");
      const hostShimCalled = join(tempDir, "host-shim-called.log");
      await mkdir(hostShimDir);
      await mkdir(shimDir);
      await mkdir(realDir);

      // 模拟本机 PATH 里已装好的 gh 替身（一旦被调用就记日志并以 127 失败）
      const hostShim = join(hostShimDir, "gh");
      await writeFile(
        hostShim,
        `#!/usr/bin/env bash\n# ${SCRIPT_PATH}\necho "HOST_SHIM_CALLED" > "${hostShimCalled}"\nexit 127\n`,
        "utf8",
      );
      await chmod(hostShim, 0o755);

      const shimBin = join(shimDir, "gh");
      await writeFile(
        shimBin,
        `#!/usr/bin/env bash\nexec env ORCA_BOARD_GH_SHIM="$0" "${process.execPath}" "${SCRIPT_PATH}" "$@"\n`,
        "utf8",
      );
      await chmod(shimBin, 0o755);

      const realBin = join(realDir, "gh");
      await writeFile(realBin, "#!/usr/bin/env bash\necho REAL_GH_OK\n", "utf8");
      await chmod(realBin, 0o755);

      const pollutedHostEnv: Record<string, string | undefined> = {
        PATH: [hostShimDir, process.env["PATH"] ?? ""].join(delimiter),
      };
      const isolated = await createIsolatedToolBin({
        dir: join(tempDir, "isolated-from-polluted-host"),
        hostEnv: pollutedHostEnv,
        includeGitleaks: true,
      });

      const env: Record<string, string | undefined> = {
        PATH: [shimDir, realDir, isolated.binDir].join(delimiter),
        HOME: fakeHomeDir,
        ORCA_BOARD_PRIVATE_GITLEAKS: fakePrivateConfigPath,
      };
      expect(env["PATH"]).not.toContain(hostShimDir);

      const viewRes = await spawnCommand({
        bin: shimBin,
        args: ["issue", "view", "23"],
        cwd: tempDir,
        env,
      });
      expect(viewRes.code).toBe(0);
      expect(viewRes.stdout.trim()).toBe("REAL_GH_OK");

      const blockedRes = await spawnCommand({
        bin: shimBin,
        args: ["issue", "comment", "23", "--body", "含 fake-host-alpha-88"],
        cwd: tempDir,
        env,
      });
      expect(blockedRes.code).toBe(1);
      expect(blockedRes.stderr).toContain("fake-private-host");

      await expect(access(hostShimCalled)).rejects.toThrow();
    },
    E2E_TIMEOUT_MS,
  );

  it(
    "复现并拦下 #51 第 9 条：-h 混用、连写短参数、--fill、gh api 网址与 -H、gh release upload",
    async () => {
      const fakeToken = buildFakeGitHubToken();
      const deps = createTestDeps();

      // 1. -h 混用与 -t -h
      const rHelpVal = await checkGhInvocation(
        ["issue", "create", "-t", "-h", "-b", `token=${fakeToken}`],
        deps,
      );
      expect(rHelpVal.action).toBe("deny");

      const rHelpMixed = await checkGhInvocation(
        ["issue", "create", "-t", "x", "-h", "-b", `token=${fakeToken}`],
        deps,
      );
      expect(rHelpMixed.action).toBe("deny");

      // 2. 连写短参数（-db<值> 与 -dF<文件>）
      const rClusterBody = await checkGhInvocation(
        ["pr", "create", "-t", "x", `-dbtoken=${fakeToken}`],
        deps,
      );
      expect(rClusterBody.action).toBe("deny");

      const secretFile = join(tempDir, "cluster-secret.md");
      await writeFile(secretFile, `token=${fakeToken}\n`, "utf8");
      const rClusterFile = await checkGhInvocation(
        ["pr", "create", "-t", "x", `-dF${secretFile}`],
        deps,
      );
      expect(rClusterFile.action).toBe("deny");

      // 3. gh api 网址查询参数与 -H
      const rApiUrl = await checkGhInvocation(
        ["api", `repos/o/r/issues?body=${fakeToken}`],
        deps,
      );
      expect(rApiUrl.action).toBe("deny");

      const rApiHeader = await checkGhInvocation(
        ["api", "repos/o/r/issues", "-H", `X-Token: ${fakeToken}`],
        deps,
      );
      expect(rApiHeader.action).toBe("deny");

      // 4. gh release upload 附件内容与 #标签
      const rUploadFile = await checkGhInvocation(
        ["release", "upload", "v1.0.0", secretFile],
        deps,
      );
      expect(rUploadFile.action).toBe("deny");

      const cleanAsset = join(tempDir, "clean-asset.txt");
      await writeFile(cleanAsset, "干净文件\n", "utf8");
      const rUploadLabel = await checkGhInvocation(
        ["release", "upload", "v1.0.0", `${cleanAsset}#含 fake-host-alpha-88`],
        deps,
      );
      expect(rUploadLabel.action).toBe("deny");

      // 5. gh pr create --fill / -f / -df 读取本地分支提交说明：含假密钥拦下、干净提交放行
      const fillTools = await createIsolatedToolBin({
        dir: join(tempDir, "fill-tool-bin"),
        hostEnv: process.env,
        includeGit: true,
        includeGitleaks: true,
      });
      if (fillTools.realGitPath === null) {
        throw new Error("测试环境未找到真 git");
      }
      const repoDir = join(tempDir, "fill-repo");
      await mkdir(repoDir);
      const gitEnv: Record<string, string | undefined> = {
        PATH: fillTools.binDir,
        HOME: fakeHomeDir,
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
      };
      const git = async (args: readonly string[]): Promise<void> => {
        const res = await spawnCommand({
          bin: fillTools.realGitPath ?? "git",
          args,
          cwd: repoDir,
          env: gitEnv,
        });
        if (res.code !== 0) throw new Error(`git ${args.join(" ")} 失败：${res.stderr}`);
      };
      await git(["init", "-q", "-b", "main"]);
      await writeFile(join(repoDir, "a.txt"), "init\n", "utf8");
      await git(["add", "."]);
      await git(["-c", "user.name=T", "-c", "user.email=t@e.invalid", "commit", "-q", "-m", "clean init"]);
      await git(["checkout", "-q", "-b", "feat"]);
      await writeFile(join(repoDir, "b.txt"), "clean body\n", "utf8");
      await git(["add", "."]);
      await git([
        "-c",
        "user.name=T",
        "-c",
        "user.email=t@e.invalid",
        "commit",
        "-q",
        "-m",
        `feat: 带假密钥 ${fakeToken}`,
      ]);

      const fillDeps = createDefaultDeps({
        env: {
          PATH: fillTools.binDir,
          HOME: fakeHomeDir,
          ORCA_BOARD_PRIVATE_GITLEAKS: fakePrivateConfigPath,
        },
        homeDir: fakeHomeDir,
        cwd: repoDir,
        stdinIsTTY: true,
      });
      expect((await checkGhInvocation(["pr", "create", "--fill"], fillDeps)).action).toBe("deny");
      expect((await checkGhInvocation(["pr", "create", "-df"], fillDeps)).action).toBe("deny");

      // 换干净分支提交 -> --fill 放行
      await git(["checkout", "-q", "-b", "feat-clean", "main"]);
      await writeFile(join(repoDir, "c.txt"), "ok\n", "utf8");
      await git(["add", "."]);
      await git(["-c", "user.name=T", "-c", "user.email=t@e.invalid", "commit", "-q", "-m", "clean feat"]);
      expect(
        (await checkGhInvocation(["pr", "create", "--fill", "--base", "main"], fillDeps)).action,
      ).toBe("allow");
    },
    E2E_TIMEOUT_MS,
  );
});
