import { spawn } from "node:child_process";
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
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

const SCRIPT_PATH = resolve(import.meta.dirname, "check-outbound-github.ts");
const E2E_TIMEOUT_MS = 30_000;

/**
 * 运行时拼装假 GitHub PAT，避免测试源码本身命中仓库的 gitleaks 扫描。
 */
function buildFakeGitHubToken(): string {
  return [
    "ghp",
    "_",
    "FakeTest9",
    "AbCdEf1234",
    "GhIjKl5678",
    "MnOpQr90",
  ].join("");
}

function buildFakePrivateConfigToml(): string {
  return [
    "[[rules]]",
    'id = "fake-private-codename"',
    'description = "测试用假私人代号"',
    `regex = '''(?i)\\bfake-private-codename-xyz99\\b'''`,
    "",
    "[[rules]]",
    'id = "fake-private-host"',
    'description = "测试用假机器名"',
    `regex = '''(?i)\\bfake-host-alpha-88\\b'''`,
    "",
  ].join("\n");
}

function spawnCommand(params: {
  readonly bin: string;
  readonly args: readonly string[];
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly stdin?: string;
}): Promise<{
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(params.bin, params.args, {
      cwd: params.cwd,
      env: params.env,
      stdio: ["pipe", "pipe", "pipe"],
    });
    const stdoutChunks: Buffer[] = [];
    const stderrChunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => {
      stdoutChunks.push(chunk);
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderrChunks.push(chunk);
    });
    child.on("error", rejectPromise);
    child.on("close", (code) => {
      resolvePromise({
        code,
        stdout: Buffer.concat(stdoutChunks).toString("utf8"),
        stderr: Buffer.concat(stderrChunks).toString("utf8"),
      });
    });
    if (params.stdin !== undefined) {
      child.stdin.end(params.stdin);
    } else {
      child.stdin.end();
    }
  });
}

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

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "orca-outbound-e2e-"));
    fakeHomeDir = join(tempDir, "fake-home");
    fakePrivateConfigPath = join(tempDir, "fake-gitleaks-private.toml");
    await writeFile(fakePrivateConfigPath, buildFakePrivateConfigToml(), "utf8");
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  function createTestDeps(overrides?: {
    readonly privateConfigPath?: string | null;
    readonly gitleaksBin?: string;
    readonly stdinText?: string;
  }): GuardDeps {
    const env: Record<string, string | undefined> = {
      PATH: process.env["PATH"],
      HOME: fakeHomeDir,
    };
    if (overrides?.privateConfigPath !== null) {
      env["ORCA_BOARD_PRIVATE_GITLEAKS"] =
        overrides?.privateConfigPath ?? fakePrivateConfigPath;
    }
    const base = createDefaultDeps({
      env,
      homeDir: fakeHomeDir,
      cwd: tempDir,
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
        PATH: [shimDir, realDir, process.env["PATH"] ?? ""].join(delimiter),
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
});
