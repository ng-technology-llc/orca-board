import { mkdir, readFile, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { checkGhInvocation } from "../../check-outbound-github.ts";
import {
  buildFakeGitHubToken,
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
  "干净正文（内联、引用文件、gh api、标准输入 -）全部放行，非发文字命令直接放行",
  async () => {
    const cleanFile = join(fx.tempDir, "clean.md");
    await writeFile(cleanFile, "这是一段干净的正文说明。\n", "utf8");
    const deps = fx.createTestDeps({ stdinText: "来自标准输入的干净正文\n" });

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

    const stdinRes = await checkGhInvocation(["pr", "comment", "1", "--body-file", "-"], deps);
    expect(stdinRes).toEqual({
      action: "allow",
      stdinBytes: Buffer.from("来自标准输入的干净正文\n", "utf8"),
    });
  },
);

it(
  "正文带假密钥或假私人词时被拦，报告规则并打码，不回显原值",
  async () => {
    const deps = fx.createTestDeps();
    const fakeToken = buildFakeGitHubToken();

    const secretReason = requireDeniedReason(
      await checkGhInvocation(["issue", "create", "--title", "bug", "--body", `token=${fakeToken}`], deps),
    );
    expect(secretReason).toContain("github-pat");
    expect(secretReason).toContain("默认密钥规则");
    expect(secretReason).toContain("已打码");
    expect(secretReason).not.toContain(fakeToken);

    const privReason = requireDeniedReason(
      await checkGhInvocation(
        ["pr", "create", "--title", "feat", "--body", "部署在 fake-host-alpha-88 上测试通过"],
        deps,
      ),
    );
    expect(privReason).toContain("fake-private-host");
    expect(privReason).toContain("本机私人词规则");
    expect(privReason).not.toContain("fake-host-alpha-88");
  },
);

it(
  "--body-file、-F、--input、@文件、标准输入 - 里带假密钥或假私人词以及文件缺失时均被拦",
  async () => {
    const fakeToken = buildFakeGitHubToken();
    await writeFile(join(fx.tempDir, "secret.md"), `第一行正常\n第二行：${fakeToken}\n`, "utf8");
    await writeFile(join(fx.tempDir, "private.md"), "这里包含 fake-private-codename-xyz99 词条\n", "utf8");
    const deps = fx.createTestDeps();

    const r1 = requireDeniedReason(
      await checkGhInvocation(["issue", "create", "--title", "t", "--body-file", "secret.md"], deps),
    );
    expect(r1).toContain("github-pat");
    expect(r1).toContain("secret.md");
    expect(r1).toContain("第 2 行");
    expect(r1).not.toContain(fakeToken);

    const r2 = requireDeniedReason(
      await checkGhInvocation(["pr", "comment", "10", "-F", "private.md"], deps),
    );
    expect(r2).toContain("fake-private-codename");
    expect(r2).toContain("private.md");
    expect(r2).not.toContain("fake-private-codename-xyz99");

    expect(
      requireDeniedReason(
        await checkGhInvocation(["api", "repos/o/r/issues/1/comments", "--input", "private.md"], deps),
      ),
    ).toContain("fake-private-codename");

    expect(
      requireDeniedReason(
        await checkGhInvocation(["api", "repos/o/r/issues/1/comments", "-F", "body=@secret.md"], deps),
      ),
    ).toContain("github-pat");

    const r5 = requireDeniedReason(
      await checkGhInvocation(
        ["issue", "comment", "23", "--body-file", "-"],
        fx.createTestDeps({ stdinText: `标准输入里的 ${fakeToken}\n` }),
      ),
    );
    expect(r5).toContain("github-pat");
    expect(r5).toContain("标准输入 (-)");

    expect(
      requireDeniedReason(
        await checkGhInvocation(["issue", "create", "--title", "t", "--body-file", "missing.md"], deps),
      ),
    ).toContain("无法读取引用文件");
  },
);

it(
  "缺 gitleaks 或缺私人词配置时：发文字命令被拦，别的命令放行",
  async () => {
    const noGitleaksDeps = fx.createTestDeps({ gitleaksBin: join(fx.tempDir, "no-such-gitleaks") });
    expect(await checkGhInvocation(["issue", "view", "23"], noGitleaksDeps)).toEqual({
      action: "allow",
      stdinBytes: null,
    });
    expect(
      requireDeniedReason(
        await checkGhInvocation(["issue", "comment", "23", "--body", "干净正文"], noGitleaksDeps),
      ),
    ).toContain("未找到 gitleaks");

    const noPrivDeps = fx.createTestDeps({ privateConfigPath: null });
    expect(await checkGhInvocation(["pr", "list"], noPrivDeps)).toEqual({
      action: "allow",
      stdinBytes: null,
    });
    expect(
      requireDeniedReason(
        await checkGhInvocation(["pr", "create", "--title", "t", "--body", "干净正文"], noPrivDeps),
      ),
    ).toContain("缺本机私人词配置");
  },
);

it(
  "通过替身启动脚本端到端运行：真 gh 透传输出/退出码/标准输入，命中时拦下且不调真 gh",
  async () => {
    const shimDir = join(fx.tempDir, "shim-bin");
    const realDir = join(fx.tempDir, "real-bin");
    const recordFile = join(fx.tempDir, "real-gh-calls.log");
    await mkdir(shimDir);
    await mkdir(realDir);

    const shimBin = join(shimDir, "gh");
    await writeExecutableScript(
      shimBin,
      `#!/usr/bin/env bash\nexec env ORCA_BOARD_GH_SHIM="$0" "${process.execPath}" "${OUTBOUND_GH_SCRIPT}" "$@"\n`,
    );
    await writeExecutableScript(
      join(realDir, "gh"),
      [
        "#!/usr/bin/env bash",
        `printf 'ARGS:%s\\n' "$*" >> "${recordFile}"`,
        'if [ "$1" = "issue" ] && [ "$2" = "view" ]; then echo "VIEW_OK"; exit 7; fi',
        'if [ "$1" = "pr" ] && [ "$2" = "comment" ]; then body=$(cat); printf "STDIN:%s\\n" "$body"; exit 0; fi',
        "exit 0",
        "",
      ].join("\n"),
    );

    const env: Record<string, string | undefined> = {
      PATH: [shimDir, realDir, fx.toolBinDir].join(delimiter),
      HOME: fx.fakeHomeDir,
      ORCA_BOARD_REAL_GH: join(realDir, "gh"),
      ORCA_BOARD_GITLEAKS_BIN: fx.gitleaksPath,
      ORCA_BOARD_PRIVATE_GITLEAKS: fx.fakePrivateConfigPath,
    };

    const viewRes = await spawnCommand({ bin: shimBin, args: ["issue", "view", "23"], cwd: fx.tempDir, env });
    expect(viewRes.code).toBe(7);
    expect(viewRes.stdout.trim()).toBe("VIEW_OK");

    const cleanPipe = await spawnCommand({
      bin: shimBin,
      args: ["pr", "comment", "9", "--body-file", "-"],
      cwd: fx.tempDir,
      env,
      stdin: "干净的管道正文",
    });
    expect(cleanPipe.code).toBe(0);
    expect(cleanPipe.stdout.trim()).toBe("STDIN:干净的管道正文");

    const callsBeforeBlock = (await readFile(recordFile, "utf8")).trim().split("\n").length;
    const blocked = await spawnCommand({
      bin: shimBin,
      args: ["issue", "comment", "23", "--body", "含 fake-private-codename-xyz99"],
      cwd: fx.tempDir,
      env,
    });
    expect(blocked.code).toBe(1);
    expect(blocked.stderr).toContain("fake-private-codename");
    expect(blocked.stderr).not.toContain("fake-private-codename-xyz99");
    expect((await readFile(recordFile, "utf8")).trim().split("\n").length).toBe(callsBeforeBlock);
  },
);
