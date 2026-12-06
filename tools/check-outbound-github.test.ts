import { spawn } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
  analyzeOutboundGitHubCommand,
  createDefaultDeps,
  evaluateOutboundGuard,
  formatHookOutput,
  parseHookPayload,
  resolvePrivateConfigPath,
  runHookFromRawInput,
} from "./check-outbound-github.ts";

const SCRIPT_PATH = resolve(
  import.meta.dirname,
  "check-outbound-github.ts",
);

const ClaudeDenyOutputSchema = z.object({
  hookSpecificOutput: z.object({
    hookEventName: z.literal("PreToolUse"),
    permissionDecision: z.literal("deny"),
    permissionDecisionReason: z.string().min(1),
  }),
});

const AgyOutputSchema = z.object({
  decision: z.enum(["allow", "deny"]),
  reason: z.string().optional(),
});

/**
 * 在运行时拼装假 GitHub PAT，避免测试源码本身命中仓库的 gitleaks 扫描。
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

function makeClaudeInput(command: string, cwd?: string): string {
  return JSON.stringify({
    session_id: "test-session",
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
    tool_input: { command },
    ...(cwd !== undefined ? { cwd } : {}),
  });
}

function makeAgyInput(command: string, cwd?: string): string {
  return JSON.stringify({
    conversationId: "test-conv",
    hookEventName: "PreToolUse",
    toolCall: {
      id: "toolu_01",
      name: "run_command",
      args: { CommandLine: command },
    },
    ...(cwd !== undefined ? { cwd } : {}),
  });
}

function spawnHookCli(params: {
  readonly stdin: string;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly extraArgs?: readonly string[];
}): Promise<{
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn(
      process.execPath,
      [SCRIPT_PATH, ...(params.extraArgs ?? [])],
      {
        cwd: params.cwd,
        env: params.env,
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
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
    child.stdin.end(params.stdin);
  });
}

describe("钩子输入解析与输出格式（Claude Code / agy）", () => {
  it("能解析 Claude Code 与 agy 的 PreToolUse 输入并按各自规范输出", () => {
    const claude = parseHookPayload(makeClaudeInput("git status", "/tmp/demo"));
    expect(claude).toEqual({
      host: "claude",
      eventName: "PreToolUse",
      toolName: "Bash",
      command: "git status",
      hasInvalidCommandField: false,
      cwd: "/tmp/demo",
    });

    const agy = parseHookPayload(makeAgyInput("git status", "/tmp/demo"));
    expect(agy).toEqual({
      host: "agy",
      eventName: "PreToolUse",
      toolName: "run_command",
      command: "git status",
      hasInvalidCommandField: false,
      cwd: "/tmp/demo",
    });

    // Claude Code 放行必须输出空 stdout，不跳过权限确认
    expect(formatHookOutput("claude", { action: "allow" })).toEqual({
      stdout: "",
      stderr: "",
      exitCode: 0,
    });

    const claudeDeny = formatHookOutput("claude", {
      action: "deny",
      reason: "命中测试规则",
    });
    expect(claudeDeny.exitCode).toBe(0);
    expect(
      ClaudeDenyOutputSchema.parse(JSON.parse(claudeDeny.stdout)),
    ).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: "命中测试规则",
      },
    });

    // agy 放行与拦下均须 exit 0 并返回顶层 decision JSON
    const agyAllow = formatHookOutput("agy", { action: "allow" });
    expect(agyAllow.exitCode).toBe(0);
    expect(AgyOutputSchema.parse(JSON.parse(agyAllow.stdout))).toEqual({
      decision: "allow",
    });

    const agyDeny = formatHookOutput("agy", {
      action: "deny",
      reason: "命中测试规则",
    });
    expect(agyDeny.exitCode).toBe(0);
    expect(AgyOutputSchema.parse(JSON.parse(agyDeny.stdout))).toEqual({
      decision: "deny",
      reason: "命中测试规则",
    });
  });

  it("非命令类工具调用直接放行；命令字段异常或输入损坏时默认拦下", async () => {
    const deps = createDefaultDeps({
      env: {},
      homeDir: "/nonexistent-home",
      defaultCwd: "/nonexistent-cwd",
    });

    const claudeRead = await runHookFromRawInput(
      JSON.stringify({
        hook_event_name: "PreToolUse",
        tool_name: "Read",
        tool_input: { file_path: "/tmp/a.txt" },
      }),
      deps,
    );
    expect(claudeRead).toEqual({ stdout: "", stderr: "", exitCode: 0 });

    const agyRead = await runHookFromRawInput(
      JSON.stringify({
        hookEventName: "PreToolUse",
        toolCall: {
          name: "read_file",
          args: { Path: "/tmp/a.txt" },
        },
      }),
      deps,
    );
    expect(agyRead.exitCode).toBe(0);
    expect(AgyOutputSchema.parse(JSON.parse(agyRead.stdout))).toEqual({
      decision: "allow",
    });

    const badAgyCmd = await runHookFromRawInput(
      JSON.stringify({
        hookEventName: "PreToolUse",
        toolCall: { name: "run_command", args: {} },
      }),
      deps,
    );
    expect(badAgyCmd.exitCode).toBe(0);
    expect(AgyOutputSchema.parse(JSON.parse(badAgyCmd.stdout)).decision).toBe(
      "deny",
    );

    const brokenNoHost = await runHookFromRawInput("not-json", deps);
    expect(brokenNoHost.exitCode).toBe(2);
    expect(brokenNoHost.stderr).toContain("无法解析输入");

    const brokenAgyHost = await runHookFromRawInput("not-json", deps, "agy");
    expect(brokenAgyHost.exitCode).toBe(0);
    expect(
      AgyOutputSchema.parse(JSON.parse(brokenAgyHost.stdout)).decision,
    ).toBe("deny");

    const brokenClaudeHost = await runHookFromRawInput(
      "not-json",
      deps,
      "claude",
    );
    expect(brokenClaudeHost.exitCode).toBe(0);
    expect(
      ClaudeDenyOutputSchema.parse(JSON.parse(brokenClaudeHost.stdout))
        .hookSpecificOutput.permissionDecision,
    ).toBe("deny");
  });
});

describe("GitHub 发文字命令识别与引用文件提取", () => {
  it("放行普通命令、只读 gh 命令与引号中提及的 gh 文字", () => {
    const nonOutboundCommands = [
      "git status && pnpm run test",
      'echo "gh issue create --title x --body y"',
      'git commit -m "支持 gh pr comment 检查"',
      "gh issue view 23 --comments",
      "gh pr list --state open",
      "gh pr checks 12",
      "gh issue close 23",
      "gh pr merge 12 --squash",
      "gh release view v1.0.0",
      "gh api repos/org/repo/issues",
      "gh api -X GET repos/org/repo/issues -f per_page=10",
      "gh issue create --help",
      "command -v gh",
    ];

    for (const cmd of nonOutboundCommands) {
      const analysis = analyzeOutboundGitHubCommand(
        cmd,
        "/tmp/work",
        "/tmp/home",
      );
      expect(analysis.isOutbound, `不应拦截：${cmd}`).toBe(false);
    }
  });

  it("准确识别各类往 GitHub 发文字的 gh 命令、包装命令与引用文件", () => {
    const a1 = analyzeOutboundGitHubCommand(
      'GH_REPO=org/repo env FOO=1 /usr/bin/gh issue create --title "t" --body-file=./msg.md',
      "/tmp/work",
      "/tmp/home",
    );
    expect(a1.isOutbound).toBe(true);
    expect(a1.fileRefs.map((f) => f.resolvedPath)).toEqual([
      "/tmp/work/msg.md",
    ]);

    const a2 = analyzeOutboundGitHubCommand(
      "cd sub && gh pr review 5 -F review.md",
      "/tmp/work",
      "/tmp/home",
    );
    expect(a2.isOutbound).toBe(true);
    expect(a2.fileRefs.map((f) => f.resolvedPath)).toEqual([
      "/tmp/work/sub/review.md",
    ]);

    const a3 = analyzeOutboundGitHubCommand(
      "gh api repos/o/r/issues/1/comments -F body=@./comment.md --input ./extra.json",
      "/tmp/work",
      "/tmp/home",
    );
    expect(a3.isOutbound).toBe(true);
    expect(a3.fileRefs.map((f) => f.resolvedPath)).toEqual([
      "/tmp/work/comment.md",
      "/tmp/work/extra.json",
    ]);

    const a4 = analyzeOutboundGitHubCommand(
      'gh issue close 23 -c "closing note"',
      "/tmp/work",
      "/tmp/home",
    );
    expect(a4.isOutbound).toBe(true);

    const a5 = analyzeOutboundGitHubCommand(
      'gh pr merge 12 --squash -b "merge body"',
      "/tmp/work",
      "/tmp/home",
    );
    expect(a5.isOutbound).toBe(true);

    const a6 = analyzeOutboundGitHubCommand(
      "gh release create v1.0.0 \\\n  --title 'v1' \\\n  --notes-file ./notes.md",
      "/tmp/work",
      "/tmp/home",
    );
    expect(a6.isOutbound).toBe(true);
    expect(a6.fileRefs.map((f) => f.resolvedPath)).toEqual([
      "/tmp/work/notes.md",
    ]);

    const a7 = analyzeOutboundGitHubCommand(
      `gh pr create --title "feat" --body "$(cat <<'EOF'\n1) 第一条\n2) It's fine\nEOF\n)"`,
      "/tmp/work",
      "/tmp/home",
    );
    expect(a7.isOutbound).toBe(true);
    expect(a7.uninspectableReasons).toEqual([]);

    const a8 = analyzeOutboundGitHubCommand(
      `bash -c 'gh issue comment 23 --body-file note.md'`,
      "/tmp/work",
      "/tmp/home",
    );
    expect(a8.isOutbound).toBe(true);
    expect(a8.fileRefs.map((f) => f.resolvedPath)).toEqual([
      "/tmp/work/note.md",
    ]);

    const a9 = analyzeOutboundGitHubCommand(
      "cat payload.md | gh issue comment 23 --body-file -",
      "/tmp/work",
      "/tmp/home",
    );
    expect(a9.isOutbound).toBe(true);
    expect(a9.fileRefs.map((f) => f.resolvedPath)).toEqual([
      "/tmp/work/payload.md",
    ]);
  });

  it("遇到含变量的引用文件路径或无法静态检查的管道输出时记为不可检查", () => {
    const dynamicPath = analyzeOutboundGitHubCommand(
      'gh issue create --title "t" --body-file "$TMP_BODY"',
      "/tmp/work",
      "/tmp/home",
    );
    expect(dynamicPath.isOutbound).toBe(true);
    expect(dynamicPath.uninspectableReasons.length).toBeGreaterThan(0);

    const dynamicPipe = analyzeOutboundGitHubCommand(
      "node generate-body.js | gh pr comment 1 --body-file -",
      "/tmp/work",
      "/tmp/home",
    );
    expect(dynamicPipe.isOutbound).toBe(true);
    expect(dynamicPipe.uninspectableReasons.length).toBeGreaterThan(0);
  });

  it("resolvePrivateConfigPath 按环境变量优先、否则回退默认路径", () => {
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

describe("真实 gitleaks 端到端防泄露检查（使用假密钥与临时假私人词配置）", () => {
  let tempDir: string;
  let fakeHomeDir: string;
  let fakePrivateConfigPath: string;

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "orca-outbound-guard-"));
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
  }) {
    const env: Record<string, string | undefined> = {
      PATH: process.env["PATH"],
      HOME: fakeHomeDir,
    };
    if (overrides?.privateConfigPath !== null) {
      env["ORCA_BOARD_PRIVATE_GITLEAKS"] =
        overrides?.privateConfigPath ?? fakePrivateConfigPath;
    }
    return createDefaultDeps({
      env,
      homeDir: fakeHomeDir,
      defaultCwd: tempDir,
      ...(overrides?.gitleaksBin !== undefined
        ? { gitleaksBin: overrides.gitleaksBin }
        : {}),
    });
  }

  it("普通命令放行，干净的发文字命令（内联、heredoc、引用文件、gh api）放行", async () => {
    const deps = createTestDeps();
    const cleanFile = join(tempDir, "clean-body.md");
    await writeFile(cleanFile, "这是一段干净的说明文字，不含密钥或隐私。\n", "utf8");

    const cases = [
      "git status",
      'gh issue create --title "功能说明" --body "这是一段干净的正文"',
      `gh pr comment 1 --body "$(cat <<'EOF'\n1) 改动说明\n2) 验证结果通过\nEOF\n)"`,
      `gh issue comment 23 --body-file "${cleanFile}"`,
      `gh api repos/org/repo/issues/1/comments -F body=@"${cleanFile}"`,
      `gh issue comment 23 --body-file - < "${cleanFile}"`,
      'echo "干净内容" | gh pr comment 1 --body-file -',
    ];

    for (const cmd of cases) {
      const claudeDecision = await evaluateOutboundGuard(
        parseHookPayload(makeClaudeInput(cmd, tempDir)),
        deps,
      );
      expect(claudeDecision, `Claude 应放行：${cmd}`).toEqual({
        action: "allow",
      });

      const agyDecision = await evaluateOutboundGuard(
        parseHookPayload(makeAgyInput(cmd, tempDir)),
        deps,
      );
      expect(agyDecision, `agy 应放行：${cmd}`).toEqual({
        action: "allow",
      });
    }
  });

  it("发工单正文带假密钥被拦，告知命中规则且不回显原密钥", async () => {
    const deps = createTestDeps();
    const fakeToken = buildFakeGitHubToken();
    const cmd = `gh issue create --title "bug" --body "token=${fakeToken}"`;

    const decision = await evaluateOutboundGuard(
      parseHookPayload(makeClaudeInput(cmd, tempDir)),
      deps,
    );
    expect(decision.action).toBe("deny");
    if (decision.action === "deny") {
      expect(decision.reason).toContain("github-pat");
      expect(decision.reason).toContain("默认密钥规则");
      expect(decision.reason).toContain("已打码");
      expect(decision.reason).not.toContain(fakeToken);
    }
  });

  it("heredoc 正文带假私人词被拦，告知命中规则且不回显原私人词", async () => {
    const deps = createTestDeps();
    const cmd = `gh pr create --title "feat" --body "$(cat <<'EOF'\n部署在 fake-host-alpha-88 上测试通过\nEOF\n)"`;

    const decision = await evaluateOutboundGuard(
      parseHookPayload(makeAgyInput(cmd, tempDir)),
      deps,
    );
    expect(decision.action).toBe("deny");
    if (decision.action === "deny") {
      expect(decision.reason).toContain("fake-private-host");
      expect(decision.reason).toContain("本机私人词规则");
      expect(decision.reason).not.toContain("fake-host-alpha-88");
    }
  });

  it("--body-file、-F、--input、@文件 引用的文件里带假密钥或假私人词均被拦", async () => {
    const deps = createTestDeps();
    const fakeToken = buildFakeGitHubToken();

    const secretBodyFile = join(tempDir, "secret-body.md");
    await writeFile(
      secretBodyFile,
      `第一行正常\n第二行泄漏：${fakeToken}\n`,
      "utf8",
    );

    const privateBodyFile = join(tempDir, "private-body.md");
    await writeFile(
      privateBodyFile,
      "正文里提到了 fake-private-codename-xyz99 词条\n",
      "utf8",
    );

    const payloadJsonFile = join(tempDir, "payload.json");
    await writeFile(
      payloadJsonFile,
      JSON.stringify({ body: `带私人词 fake-private-codename-xyz99` }),
      "utf8",
    );

    const d1 = await evaluateOutboundGuard(
      parseHookPayload(
        makeClaudeInput(`gh issue create --title "t" --body-file secret-body.md`, tempDir),
      ),
      deps,
    );
    expect(d1.action).toBe("deny");
    if (d1.action === "deny") {
      expect(d1.reason).toContain("github-pat");
      expect(d1.reason).toContain("secret-body.md");
      expect(d1.reason).toContain("第 2 行");
      expect(d1.reason).not.toContain(fakeToken);
    }

    const d2 = await evaluateOutboundGuard(
      parseHookPayload(
        makeAgyInput(`gh pr comment 10 -F private-body.md`, tempDir),
      ),
      deps,
    );
    expect(d2.action).toBe("deny");
    if (d2.action === "deny") {
      expect(d2.reason).toContain("fake-private-codename");
      expect(d2.reason).toContain("private-body.md");
      expect(d2.reason).not.toContain("fake-private-codename-xyz99");
    }

    const d3 = await evaluateOutboundGuard(
      parseHookPayload(
        makeClaudeInput(
          `gh api repos/o/r/issues/1/comments --input payload.json`,
          tempDir,
        ),
      ),
      deps,
    );
    expect(d3.action).toBe("deny");
    if (d3.action === "deny") {
      expect(d3.reason).toContain("fake-private-codename");
      expect(d3.reason).toContain("payload.json");
    }

    const d4 = await evaluateOutboundGuard(
      parseHookPayload(
        makeAgyInput(
          `gh api repos/o/r/issues/1/comments -F body=@secret-body.md`,
          tempDir,
        ),
      ),
      deps,
    );
    expect(d4.action).toBe("deny");
    if (d4.action === "deny") {
      expect(d4.reason).toContain("github-pat");
      expect(d4.reason).toContain("secret-body.md");
    }

    // 引用文件不存在时也必须拦下
    const d5 = await evaluateOutboundGuard(
      parseHookPayload(
        makeClaudeInput(`gh issue create --title "t" --body-file missing.md`, tempDir),
      ),
      deps,
    );
    expect(d5.action).toBe("deny");
    if (d5.action === "deny") {
      expect(d5.reason).toContain("无法读取命令引用的文件");
    }
  });

  it("gitleaks 未安装时：发文字命令被拦，别的命令放行", async () => {
    const deps = createTestDeps({
      gitleaksBin: join(tempDir, "no-such-gitleaks-bin"),
    });

    const normal = await evaluateOutboundGuard(
      parseHookPayload(makeClaudeInput("git status", tempDir)),
      deps,
    );
    expect(normal).toEqual({ action: "allow" });

    const readonlyGh = await evaluateOutboundGuard(
      parseHookPayload(makeAgyInput("gh issue view 23", tempDir)),
      deps,
    );
    expect(readonlyGh).toEqual({ action: "allow" });

    const outbound = await evaluateOutboundGuard(
      parseHookPayload(
        makeClaudeInput('gh issue comment 23 --body "干净内容"', tempDir),
      ),
      deps,
    );
    expect(outbound.action).toBe("deny");
    if (outbound.action === "deny") {
      expect(outbound.reason).toContain("未找到 gitleaks");
    }
  });

  it("本机私人词配置缺失时：发文字命令被拦，别的命令放行", async () => {
    const deps = createTestDeps({ privateConfigPath: null });

    const normal = await evaluateOutboundGuard(
      parseHookPayload(makeAgyInput("pnpm run test", tempDir)),
      deps,
    );
    expect(normal).toEqual({ action: "allow" });

    const readonlyGh = await evaluateOutboundGuard(
      parseHookPayload(makeClaudeInput("gh pr list", tempDir)),
      deps,
    );
    expect(readonlyGh).toEqual({ action: "allow" });

    const outbound = await evaluateOutboundGuard(
      parseHookPayload(
        makeAgyInput('gh pr create --title "t" --body "干净内容"', tempDir),
      ),
      deps,
    );
    expect(outbound.action).toBe("deny");
    if (outbound.action === "deny") {
      expect(outbound.reason).toContain("缺本机私人词配置");
    }
  });

  it("通过 node 直接从仓库外目录运行脚本，Claude Code 与 agy 协议均端到端可用", async () => {
    const env: Record<string, string | undefined> = {
      PATH: process.env["PATH"],
      HOME: fakeHomeDir,
      ORCA_BOARD_PRIVATE_GITLEAKS: fakePrivateConfigPath,
    };

    const claudeClean = await spawnHookCli({
      stdin: makeClaudeInput('gh issue comment 23 --body "干净正文"', tempDir),
      cwd: tempDir,
      env,
    });
    expect(claudeClean.code).toBe(0);
    expect(claudeClean.stdout).toBe("");
    expect(claudeClean.stderr).toBe("");

    const claudeBlocked = await spawnHookCli({
      stdin: makeClaudeInput(
        'gh issue comment 23 --body "含 fake-private-codename-xyz99"',
        tempDir,
      ),
      cwd: tempDir,
      env,
    });
    expect(claudeBlocked.code).toBe(0);
    const parsedClaude = ClaudeDenyOutputSchema.parse(
      JSON.parse(claudeBlocked.stdout),
    );
    expect(parsedClaude.hookSpecificOutput.permissionDecisionReason).toContain(
      "fake-private-codename",
    );

    const agyClean = await spawnHookCli({
      stdin: makeAgyInput("git status", tempDir),
      cwd: tempDir,
      env,
    });
    expect(agyClean.code).toBe(0);
    expect(AgyOutputSchema.parse(JSON.parse(agyClean.stdout))).toEqual({
      decision: "allow",
    });

    const agyBlocked = await spawnHookCli({
      stdin: makeAgyInput(
        `gh pr comment 1 --body "leak=${buildFakeGitHubToken()}"`,
        tempDir,
      ),
      cwd: tempDir,
      env,
    });
    expect(agyBlocked.code).toBe(0);
    const parsedAgy = AgyOutputSchema.parse(JSON.parse(agyBlocked.stdout));
    expect(parsedAgy.decision).toBe("deny");
    expect(parsedAgy.reason).toContain("github-pat");
  });
});
