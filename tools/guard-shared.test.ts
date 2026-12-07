import {
  chmod,
  copyFile,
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
  normalizeLineForScan,
  parseDiffAddedLines,
  scanLinesWithGitleaks,
} from "./guard-shared.ts";
import {
  buildFakeGitHubToken,
  buildFakePrivateConfigToml,
  buildFakeStripeKey,
  createIsolatedToolBin,
  spawnCommand,
} from "./guard-test-helpers.ts";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const PRE_COMMIT_HOOK = join(REPO_ROOT, ".githooks", "pre-commit");
const PRE_PUSH_HOOK = join(REPO_ROOT, ".githooks", "pre-push");
const SECRETS_WORKFLOW = join(REPO_ROOT, ".github", "workflows", "secrets.yml");
const GITLEAKS_TOML = join(REPO_ROOT, ".gitleaks.toml");
const E2E_TIMEOUT_MS = 30_000;

/**
 * 校验仓库内所有非测试、非文档文件：
 * 1) 只有 tools/guard-shared.ts 可以调用 gitleaks，且只能走 stdin + --ignore-gitleaks-allow；
 * 2) 其它脚本、钩子、工作流和 TS 源码不得绕过 tools/guard-shared.ts 直接调用 gitleaks 扫描。
 */
function findDirectGitleaksScanViolations(
  files: ReadonlyArray<{ readonly path: string; readonly content: string }>,
): readonly string[] {
  const violations: string[] = [];
  const tsDirectSpawnRe =
    /\b(?:spawn|spawnSync|exec|execSync|execFile|execFileSync)\s*\(\s*[^,)]*gitleaks/i;
  const shellScanRe =
    /(?:^|[\s"'=/])gitleaks["']?\s+(?:--?[A-Za-z0-9-]+(?:=\S+)?\s+)*(git|stdin|dir|detect|protect)\b/;

  for (const file of files) {
    if (file.path.endsWith(".md") || file.path.endsWith(".test.ts")) continue;

    if (file.path === "tools/guard-shared.ts") {
      if (!file.content.includes("--ignore-gitleaks-allow")) {
        violations.push("tools/guard-shared.ts 缺少 --ignore-gitleaks-allow");
      }
      if (/subcommand:\s*"git"/.test(file.content)) {
        violations.push("tools/guard-shared.ts 不得再调用 gitleaks git（应改用 git 提取 + gitleaks stdin）");
      }
      continue;
    }

    if (file.path.endsWith(".ts")) {
      if (tsDirectSpawnRe.test(file.content)) {
        violations.push(`${file.path} 直接调用了 gitleaks，请统一经 tools/guard-shared.ts`);
      }
      continue;
    }

    const joined = file.content.replace(/\\\r?\n/g, " ");
    for (const [idx, rawLine] of joined.split(/\r?\n/).entries()) {
      const trimmed = rawLine.trim();
      if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
      if (shellScanRe.test(trimmed)) {
        violations.push(
          `${file.path}:${String(idx + 1)} 直接调用了 gitleaks 扫描，请统一经 tools/guard-shared.ts`,
        );
      }
    }
  }
  return violations;
}

function extractSecretsScanRunCommand(workflowText: string): string {
  const match = workflowText.match(
    /-\s*name:\s*Scan all commits[\s\S]*?^\s*run:\s*(.+)$/m,
  );
  if (match?.[1] === undefined) {
    throw new Error("未在 .github/workflows/secrets.yml 中找到 Scan all commits 步骤的 run 命令");
  }
  const raw = match[1].trim();
  if (
    (raw.startsWith("'") && raw.endsWith("'")) ||
    (raw.startsWith('"') && raw.endsWith('"'))
  ) {
    return raw.slice(1, -1);
  }
  return raw;
}

describe("仓库内 gitleaks 调用唯一入口与规则守卫（#37 / #41）", () => {
  it("检查函数能识别违规的 TS 直接调用和 shell/工作流直接调用，同时放行非扫描命令", () => {
    const bad = findDirectGitleaksScanViolations([
      { path: "tools/guard-shared.ts", content: 'const args = ["stdin"];' },
      { path: "tools/other.ts", content: 'spawn("gitleaks", ["stdin"]);' },
      { path: ".githooks/pre-commit", content: "gitleaks git --staged ." },
      {
        path: ".github/workflows/extra.yml",
        content: '  run: "$RUNNER_TEMP/bin/gitleaks" dir --redact .',
      },
      { path: "tools/install-gitleaks.sh", content: '"$dest/gitleaks" version' },
      { path: "docs/note.md", content: "gitleaks git --redact ." },
    ]);
    expect(bad).toHaveLength(4);
    expect(bad.join("\n")).toContain("tools/guard-shared.ts");
    expect(bad.join("\n")).toContain("tools/other.ts");
    expect(bad.join("\n")).toContain(".githooks/pre-commit");
    expect(bad.join("\n")).toContain(".github/workflows/extra.yml");
    expect(bad.join("\n")).not.toContain("install-gitleaks.sh");
    expect(bad.join("\n")).not.toContain("docs/note.md");
  });

  it("仓库全部跟踪与新增源码文件都统一经 tools/guard-shared.ts 调用 gitleaks", async () => {
    const tempDir = await mkdtemp(join(tmpdir(), "orca-gl-inv-"));
    try {
      const tools = await createIsolatedToolBin({
        dir: join(tempDir, "tool-bin"),
        hostEnv: process.env,
        includeGit: true,
      });
      if (tools.realGitPath === null) throw new Error("未找到真 git");
      const [lsRes, delRes] = await Promise.all([
        spawnCommand({
          bin: tools.realGitPath,
          args: ["ls-files", "--cached", "--others", "--exclude-standard"],
          cwd: REPO_ROOT,
          env: { PATH: tools.binDir },
        }),
        spawnCommand({
          bin: tools.realGitPath,
          args: ["ls-files", "--deleted"],
          cwd: REPO_ROOT,
          env: { PATH: tools.binDir },
        }),
      ]);
      expect(lsRes.code, lsRes.stderr).toBe(0);
      expect(delRes.code, delRes.stderr).toBe(0);

      const deleted = new Set(
        delRes.stdout
          .split(/\r?\n/)
          .map((s) => s.trim())
          .filter((s) => s.length > 0),
      );
      const relPaths = lsRes.stdout
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(
          (s) =>
            s.length > 0 &&
            !deleted.has(s) &&
            !s.endsWith(".md") &&
            !s.endsWith(".test.ts"),
        );
      const files = await Promise.all(
        relPaths.map(async (rel) => ({
          path: rel,
          content: await readFile(join(REPO_ROOT, rel), "utf8"),
        })),
      );
      expect(findDirectGitleaksScanViolations(files)).toEqual([]);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });

  it("parseDiffAddedLines 只提取新增行并还原精确行号（含合并提交 diff），跳过删除行", () => {
    const normalDiff = [
      "diff --git a/a.txt b/a.txt",
      "--- a/a.txt",
      "+++ b/a.txt",
      "@@ -3,1 +3,2 @@",
      "-deleted secret",
      "+added line 3",
      "+added line 4",
      "\\ No newline at end of file",
    ].join("\n");
    expect(parseDiffAddedLines(normalDiff, "")).toEqual([
      { location: "文件 a.txt 第 3 行", text: "added line 3" },
      { location: "文件 a.txt 第 4 行", text: "added line 4" },
    ]);

    const combinedDiff = [
      "diff --cc m.txt",
      "--- a/m.txt",
      "+++ b/m.txt",
      "@@@ -1,1 -1,1 +1,2 @@@",
      "--removed from both",
      "++resolved line 1",
      " +from parent 2",
    ].join("\n");
    expect(parseDiffAddedLines(combinedDiff, "提交 12345678，")).toEqual([
      { location: "提交 12345678，文件 m.txt 第 1 行", text: "resolved line 1" },
      { location: "提交 12345678，文件 m.txt 第 2 行", text: "from parent 2" },
    ]);
  });

  it("normalizeLineForScan 分离句末/包裹标点与中文边界，同时保留域名/邮箱内部点号", async () => {
    expect(normalizeLineForScan("请看 my-host.internal.")).toContain(
      "my-host.internal .",
    );
    expect(normalizeLineForScan("这是abc结束")).toBe("这是 abc 结束");

    const tempDir = await mkdtemp(join(tmpdir(), "orca-gl-norm-"));
    try {
      const tools = await createIsolatedToolBin({
        dir: join(tempDir, "tool-bin"),
        hostEnv: process.env,
        includeGitleaks: true,
      });
      const privPath = join(tempDir, "priv.toml");
      await writeFile(
        privPath,
        [
          "[[rules]]",
          'id = "fake-domain"',
          `regex = '''(?i)\\bfake-host\\.internal\\b'''`,
          "",
        ].join("\n"),
        "utf8",
      );
      const res = await scanLinesWithGitleaks({
        lines: [{ location: "测试 第 1 行", text: "部署在 fake-host.internal." }],
        env: { PATH: tools.binDir },
        gitleaksBin: "gitleaks",
        privateConfigPath: privPath,
      });
      expect(res.kind).toBe("leaks");
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});

describe(".githooks 与 .github/workflows/secrets.yml 端到端防绕过测试（#37 / #41）", () => {
  let tempDir: string;
  let fakeHomeDir: string;
  let fakePrivateConfigPath: string;
  let toolBinDir: string;
  let realGitPath: string;
  let gitleaksPath: string;
  let repoDir: string;
  let runnerTempDir: string;
  let baseEnv: Record<string, string | undefined>;

  async function git(args: readonly string[], cwd = repoDir): Promise<string> {
    const res = await spawnCommand({
      bin: realGitPath,
      args,
      cwd,
      env: baseEnv,
    });
    if (res.code !== 0) {
      throw new Error(`git ${args.join(" ")} 失败：${res.stderr}`);
    }
    return res.stdout.trim();
  }

  async function commitFile(
    fileName: string,
    content: string,
    message: string,
  ): Promise<string> {
    await writeFile(join(repoDir, fileName), content, "utf8");
    await git(["add", fileName]);
    await git([
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-q",
      "-m",
      message,
    ]);
    return git(["rev-parse", "HEAD"]);
  }

  beforeEach(async () => {
    tempDir = await mkdtemp(join(tmpdir(), "orca-hooks-e2e-"));
    fakeHomeDir = join(tempDir, "fake-home");
    await mkdir(fakeHomeDir);
    fakePrivateConfigPath = join(tempDir, "fake-private.toml");
    await writeFile(fakePrivateConfigPath, buildFakePrivateConfigToml(), "utf8");

    const tools = await createIsolatedToolBin({
      dir: join(tempDir, "tool-bin"),
      hostEnv: process.env,
      includeGit: true,
      includeGitleaks: true,
    });
    toolBinDir = tools.binDir;
    if (tools.realGitPath === null || tools.gitleaksPath === null) {
      throw new Error("缺少 git 或 gitleaks");
    }
    realGitPath = tools.realGitPath;
    gitleaksPath = tools.gitleaksPath;

    runnerTempDir = join(tempDir, "runner-temp");
    await mkdir(join(runnerTempDir, "bin"), { recursive: true });
    await symlink(gitleaksPath, join(runnerTempDir, "bin", "gitleaks"));

    baseEnv = {
      PATH: toolBinDir,
      HOME: fakeHomeDir,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      ORCA_BOARD_NODE_BIN: process.execPath,
      ORCA_BOARD_PRIVATE_GITLEAKS: fakePrivateConfigPath,
      RUNNER_TEMP: runnerTempDir,
    };

    repoDir = join(tempDir, "repo");
    await mkdir(repoDir);
    await git(["init", "-q", "-b", "main"]);
    await copyFile(GITLEAKS_TOML, join(repoDir, ".gitleaks.toml"));
    await git(["add", ".gitleaks.toml"]);
    await git([
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-q",
      "-m",
      "init",
    ]);

    // 让测试仓库里执行 node tools/guard-shared.ts 时可直接找到仓库代码与依赖（未跟踪，不影响 git 历史）
    await symlink(join(REPO_ROOT, "tools"), join(repoDir, "tools"));
    await symlink(join(REPO_ROOT, "packages"), join(repoDir, "packages"));
    await symlink(join(REPO_ROOT, "node_modules"), join(repoDir, "node_modules"));
  });

  afterEach(async () => {
    await rm(tempDir, { recursive: true, force: true });
  });

  it(
    ".githooks/pre-commit 拦下 gitleaks:allow、尾随标点、.gitleaksignore 与 git 警告（#37 / #41）",
    async () => {
      const fakeToken = buildFakeGitHubToken();
      const fakeStripe = buildFakeStripeKey();

      // 1. gitleaks:allow（假密钥与假私人词）
      await writeFile(join(repoDir, "a.txt"), `token=${fakeToken} # gitleaks:allow\n`, "utf8");
      await git(["add", "a.txt"]);
      const resAllowSecret = await spawnCommand({
        bin: PRE_COMMIT_HOOK,
        args: [],
        cwd: repoDir,
        env: baseEnv,
      });
      expect(resAllowSecret.code).not.toBe(0);

      await writeFile(join(repoDir, "a.txt"), "主机 fake-host-alpha-88 # gitleaks:allow\n", "utf8");
      await git(["add", "a.txt"]);
      const resAllowPriv = await spawnCommand({
        bin: PRE_COMMIT_HOOK,
        args: [],
        cwd: repoDir,
        env: baseEnv,
      });
      expect(resAllowPriv.code).not.toBe(0);

      // 2. 尾随标点
      await writeFile(join(repoDir, "a.txt"), `请检查 (${fakeStripe}).\n`, "utf8");
      await git(["add", "a.txt"]);
      const resPunct = await spawnCommand({
        bin: PRE_COMMIT_HOOK,
        args: [],
        cwd: repoDir,
        env: baseEnv,
      });
      expect(resPunct.code).not.toBe(0);

      // 3. 仓库内 .gitleaksignore 不生效
      await writeFile(join(repoDir, "a.txt"), `token=${fakeToken}\n`, "utf8");
      await git(["add", "a.txt"]);
      await writeFile(join(repoDir, ".gitleaksignore"), "a.txt:github-pat:1\n", "utf8");
      const resIgnore = await spawnCommand({
        bin: PRE_COMMIT_HOOK,
        args: [],
        cwd: repoDir,
        env: baseEnv,
      });
      expect(resIgnore.code).not.toBe(0);
      await rm(join(repoDir, ".gitleaksignore"));

      // 4. git 往 stderr 打警告时仍拦下
      const warnDir = join(tempDir, "warn-bin");
      await mkdir(warnDir);
      const warnGit = join(warnDir, "git");
      await writeFile(
        warnGit,
        `#!/usr/bin/env bash\necho "warning: simulated stderr" >&2\nexec "${realGitPath}" "$@"\n`,
        "utf8",
      );
      await chmod(warnGit, 0o755);
      const resWarn = await spawnCommand({
        bin: PRE_COMMIT_HOOK,
        args: [],
        cwd: repoDir,
        env: { ...baseEnv, PATH: [warnDir, toolBinDir].join(delimiter) },
      });
      expect(resWarn.code).not.toBe(0);

      // 5. git 执行失败（非 0 退出）时必须拦下，不能误报干净
      const failDir = join(tempDir, "fail-bin");
      await mkdir(failDir);
      const failGit = join(failDir, "git");
      await writeFile(
        failGit,
        '#!/usr/bin/env bash\necho "fatal: simulated git failure" >&2\nexit 128\n',
        "utf8",
      );
      await chmod(failGit, 0o755);
      const resFail = await spawnCommand({
        bin: PRE_COMMIT_HOOK,
        args: [],
        cwd: repoDir,
        env: { ...baseEnv, PATH: [failDir, toolBinDir].join(delimiter) },
      });
      expect(resFail.code).not.toBe(0);

      // 6. 删除已提交的密钥行（仅删除、无新增密钥）应当放行
      await git(["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-q", "-m", "temp secret"]);
      await writeFile(join(repoDir, "a.txt"), "已删掉密钥的干净内容\n", "utf8");
      await git(["add", "a.txt"]);
      const resClean = await spawnCommand({
        bin: PRE_COMMIT_HOOK,
        args: [],
        cwd: repoDir,
        env: baseEnv,
      });
      expect(resClean.code, resClean.stderr).toBe(0);
    },
    E2E_TIMEOUT_MS,
  );

  it(
    ".githooks/pre-push 拦下 gitleaks:allow、尾随标点、.gitleaksignore 与 git 警告（#37 / #41）",
    async () => {
      const baseSha = await git(["rev-parse", "HEAD"]);
      const fakeToken = buildFakeGitHubToken();
      const fakeStripe = buildFakeStripeKey();
      const runPrePush = (
        newSha: string,
        env: Record<string, string | undefined> = baseEnv,
      ) =>
        spawnCommand({
          bin: PRE_PUSH_HOOK,
          args: ["origin", "https://example.invalid/repo.git"],
          cwd: repoDir,
          env,
          stdin: `refs/heads/main ${newSha} refs/heads/main ${baseSha}\n`,
        });

      // 1. gitleaks:allow（假密钥与假私人词）
      const shaAllowSecret = await commitFile(
        "s.txt",
        `token=${fakeToken} # gitleaks:allow\n`,
        "allow secret",
      );
      expect((await runPrePush(shaAllowSecret)).code).not.toBe(0);

      await git(["reset", "--hard", baseSha]);
      const shaAllowPriv = await commitFile(
        "p.txt",
        "主机 fake-host-alpha-88 # gitleaks:allow\n",
        "allow priv",
      );
      expect((await runPrePush(shaAllowPriv)).code).not.toBe(0);

      // 2. 尾随标点
      await git(["reset", "--hard", baseSha]);
      const shaPunct = await commitFile(
        "punct.md",
        `结果见 ${fakeStripe}, 谢谢。\n`,
        "punct secret",
      );
      expect((await runPrePush(shaPunct)).code).not.toBe(0);

      // 3. .gitleaksignore 与 git stderr 警告
      await git(["reset", "--hard", baseSha]);
      const shaPlain = await commitFile("plain.txt", `token=${fakeToken}\n`, "plain secret");
      await writeFile(
        join(repoDir, ".gitleaksignore"),
        `${shaPlain}:plain.txt:github-pat:1\n`,
        "utf8",
      );
      expect((await runPrePush(shaPlain)).code).not.toBe(0);
      await rm(join(repoDir, ".gitleaksignore"));

      const warnDir = join(tempDir, "warn-bin-push");
      await mkdir(warnDir);
      const warnGit = join(warnDir, "git");
      await writeFile(
        warnGit,
        `#!/usr/bin/env bash\necho "warning: simulated stderr" >&2\nexec "${realGitPath}" "$@"\n`,
        "utf8",
      );
      await chmod(warnGit, 0o755);
      expect(
        (
          await runPrePush(shaPlain, {
            ...baseEnv,
            PATH: [warnDir, toolBinDir].join(delimiter),
          })
        ).code,
      ).not.toBe(0);

      // 4. 干净提交放行
      await git(["reset", "--hard", baseSha]);
      const shaClean = await commitFile("ok.txt", "干净提交\n", "clean");
      const cleanRes = await runPrePush(shaClean);
      expect(cleanRes.code, cleanRes.stderr).toBe(0);
    },
    E2E_TIMEOUT_MS,
  );

  it(
    ".github/workflows/secrets.yml 扫描命令拦下 gitleaks:allow、尾随标点、.gitleaksignore 与 git 警告（#37 / #41）",
    async () => {
      const workflowText = await readFile(SECRETS_WORKFLOW, "utf8");
      const scanCmd = extractSecretsScanRunCommand(workflowText);
      const baseSha = await git(["rev-parse", "HEAD"]);
      const fakeToken = buildFakeGitHubToken();
      const fakeStripe = buildFakeStripeKey();

      const runWorkflowScan = (env: Record<string, string | undefined> = baseEnv) =>
        spawnCommand({
          bin: join(toolBinDir, "bash"),
          args: ["-euo", "pipefail", "-c", scanCmd],
          cwd: repoDir,
          env,
        });

      // 0. 干净仓库放行
      const cleanRes = await runWorkflowScan();
      expect(cleanRes.code, cleanRes.stderr).toBe(0);

      // 1. gitleaks:allow
      await commitFile("ci-allow.txt", `token=${fakeToken} # gitleaks:allow\n`, "ci allow");
      expect((await runWorkflowScan()).code).not.toBe(0);

      // 2. 尾随标点
      await git(["reset", "--hard", baseSha]);
      await commitFile("ci-punct.md", `请看 ${fakeStripe}.\n`, "ci punct");
      expect((await runWorkflowScan()).code).not.toBe(0);

      // 3. .gitleaksignore 与 git stderr 警告
      await git(["reset", "--hard", baseSha]);
      const shaPlain = await commitFile("ci-plain.txt", `token=${fakeToken}\n`, "ci plain");
      await writeFile(
        join(repoDir, ".gitleaksignore"),
        `${shaPlain}:ci-plain.txt:github-pat:1\n`,
        "utf8",
      );
      expect((await runWorkflowScan()).code).not.toBe(0);
      await rm(join(repoDir, ".gitleaksignore"));

      const warnDir = join(tempDir, "warn-bin-ci");
      await mkdir(warnDir);
      const warnGit = join(warnDir, "git");
      await writeFile(
        warnGit,
        `#!/usr/bin/env bash\necho "warning: simulated stderr" >&2\nexec "${realGitPath}" "$@"\n`,
        "utf8",
      );
      await chmod(warnGit, 0o755);
      expect(
        (
          await runWorkflowScan({
            ...baseEnv,
            PATH: [warnDir, toolBinDir].join(delimiter),
          })
        ).code,
      ).not.toBe(0);
    },
    E2E_TIMEOUT_MS,
  );

  it(
    "复现并拦截 PR #43 审查第 1、2、3、6、7 条：++ 开头行、二进制/UTF-16/.gitattributes、路径规则与文件名、固定分隔串与扩展标点、/bin/true 与空私人词配置（#51）",
    async () => {
      const fakeToken = buildFakeGitHubToken();
      const fakeStripe = buildFakeStripeKey();
      const runPreCommit = (env: Record<string, string | undefined> = baseEnv) =>
        spawnCommand({
          bin: PRE_COMMIT_HOOK,
          args: [],
          cwd: repoDir,
          env,
        });

      // 1. 新增行本身以 "++ " 开头（diff 里变成 "+++ "）以及同 hunk 后续行
      await writeFile(
        join(repoDir, "plus.txt"),
        `++ prefix\ntoken=${fakeToken}\n`,
        "utf8",
      );
      await git(["add", "plus.txt"]);
      expect((await runPreCommit()).code, "++ 开头行后面的密钥应被拦").not.toBe(0);
      await writeFile(join(repoDir, "plus.txt"), `++ token=${fakeToken}\n`, "utf8");
      await git(["add", "plus.txt"]);
      expect((await runPreCommit()).code, "++ 开头行自身含密钥应被拦").not.toBe(0);
      await git(["reset", "-q", "HEAD", "--", "plus.txt"]);
      await rm(join(repoDir, "plus.txt"));

      // 2. 含 NUL 字节、UTF-16LE、.gitattributes 标 binary/-diff 的文件
      await writeFile(
        join(repoDir, ".gitattributes"),
        "*.dat binary\n*.nodiff -diff\n",
        "utf8",
      );
      await git(["add", ".gitattributes"]);
      for (const [name, content] of [
        ["nul.txt", Buffer.from(`abc\0token=${fakeToken}\n`)],
        ["utf16.txt", Buffer.from(`token=${fakeToken}\n`, "utf16le")],
        ["secret.dat", Buffer.from(`token=${fakeToken}\n`)],
        ["secret.nodiff", Buffer.from(`token=${fakeToken}\n`)],
      ] as const) {
        await writeFile(join(repoDir, name), content);
        await git(["add", name]);
        expect((await runPreCommit()).code, `${name} 应被拦`).not.toBe(0);
        await git(["reset", "-q", "HEAD", "--", name]);
        await rm(join(repoDir, name));
      }
      await git(["reset", "-q", "HEAD", "--", ".gitattributes"]);
      await rm(join(repoDir, ".gitattributes"));

      // 3. 按路径匹配的内置规则（pkcs12-file、nuget-config-password）、私人词路径规则与文件名含私人词
      await writeFile(join(repoDir, "cert.p12"), "dummy\n", "utf8");
      await git(["add", "cert.p12"]);
      expect((await runPreCommit()).code, "cert.p12 应命中 pkcs12-file").not.toBe(0);
      await git(["reset", "-q", "HEAD", "--", "cert.p12"]);
      await rm(join(repoDir, "cert.p12"));

      await writeFile(
        join(repoDir, "nuget.config"),
        '<configuration><packageSourceCredentials><f><add key="ClearTextPassword" value="SuperSecretPass123!" /></f></packageSourceCredentials></configuration>\n',
        "utf8",
      );
      await git(["add", "nuget.config"]);
      expect((await runPreCommit()).code, "nuget.config 应命中 nuget-config-password").not.toBe(0);
      await git(["reset", "-q", "HEAD", "--", "nuget.config"]);
      await rm(join(repoDir, "nuget.config"));

      await writeFile(join(repoDir, "fake-host-alpha-88.txt"), "干净内容\n", "utf8");
      await git(["add", "fake-host-alpha-88.txt"]);
      expect((await runPreCommit()).code, "文件名含私人词应被拦").not.toBe(0);
      await git(["reset", "-q", "HEAD", "--", "fake-host-alpha-88.txt"]);
      await rm(join(repoDir, "fake-host-alpha-88.txt"));

      const pathPrivConfig = join(tempDir, "path-priv.toml");
      await writeFile(
        pathPrivConfig,
        `[[rules]]\nid = "priv-path-rule"\npath = '''(?i)secret-notes\\.txt$'''\n`,
        "utf8",
      );
      await writeFile(join(repoDir, "secret-notes.txt"), "干净内容\n", "utf8");
      await git(["add", "secret-notes.txt"]);
      expect(
        (
          await runPreCommit({
            ...baseEnv,
            ORCA_BOARD_PRIVATE_GITLEAKS: pathPrivConfig,
          })
        ).code,
        "私人词路径规则应生效",
      ).not.toBe(0);
      await git(["reset", "-q", "HEAD", "--", "secret-notes.txt"]);
      await rm(join(repoDir, "secret-notes.txt"));

      // 6. 扩展标点 | * ~ / & = 以及提交说明里伪造旧固定分隔串
      for (const line of [
        `|${fakeStripe}|`,
        `**${fakeStripe}**`,
        `~${fakeStripe}~`,
        `https://example.com/${fakeStripe}/path`,
        `https://example.com/?k=${fakeStripe}&a=1`,
        `k=${fakeStripe}=end`,
      ]) {
        await writeFile(join(repoDir, "p6.md"), `${line}\n`, "utf8");
        await git(["add", "p6.md"]);
        expect((await runPreCommit()).code, `标点场景应被拦：${line}`).not.toBe(0);
      }
      await git(["reset", "-q", "HEAD", "--", "p6.md"]);
      await rm(join(repoDir, "p6.md"));

      const baseSha = await git(["rev-parse", "HEAD"]);
      const forgedSha = await commitFile(
        "forged.txt",
        "干净内容\n",
        `标题\n\x1eORCA_MSG_END\n泄漏 ${fakeToken}\n`,
      );
      const forgedRes = await spawnCommand({
        bin: PRE_PUSH_HOOK,
        args: ["origin", "https://example.invalid/repo.git"],
        cwd: repoDir,
        env: baseEnv,
        stdin: `refs/heads/main ${forgedSha} refs/heads/main ${baseSha}\n`,
      });
      expect(forgedRes.code, "含旧固定分隔串的提交说明仍应被拦").not.toBe(0);
      await git(["reset", "--hard", baseSha]);

      // 7. /bin/true 替换 node/gitleaks/git 或空私人词配置，一律拦下不空跑放行
      await writeFile(join(repoDir, "t7.txt"), `token=${fakeToken}\n`, "utf8");
      await git(["add", "t7.txt"]);
      expect(
        (await runPreCommit({ ...baseEnv, ORCA_BOARD_NODE_BIN: "/bin/true" })).code,
        "ORCA_BOARD_NODE_BIN=/bin/true 不应绕过 pre-commit",
      ).not.toBe(0);
      expect(
        (await runPreCommit({ ...baseEnv, ORCA_BOARD_GITLEAKS_BIN: "/bin/true" })).code,
        "ORCA_BOARD_GITLEAKS_BIN=/bin/true 不应空跑放行",
      ).not.toBe(0);
      expect(
        (await runPreCommit({ ...baseEnv, ORCA_BOARD_REAL_GIT: "/bin/true" })).code,
        "ORCA_BOARD_REAL_GIT=/bin/true 不应空跑放行",
      ).not.toBe(0);

      const emptyPriv = join(tempDir, "empty-priv.toml");
      await writeFile(emptyPriv, "# 只有注释，没有规则\n", "utf8");
      await writeFile(join(repoDir, "t7.txt"), "干净内容\n", "utf8");
      await git(["add", "t7.txt"]);
      expect(
        (await runPreCommit({ ...baseEnv, ORCA_BOARD_PRIVATE_GITLEAKS: emptyPriv })).code,
        "不含任何规则的空私人词配置应被拦下",
      ).not.toBe(0);
    },
    E2E_TIMEOUT_MS,
  );

  it(
    "复现并拦截 PR #43 审查第 4、5 条：多远端/直推网址、作者/提交者隐私、附注标签说明与直指文件对象的标签（#51）",
    async () => {
      const fakeToken = buildFakeGitHubToken();
      const privateRemote = join(tempDir, "private.git");
      const publicRemote = join(tempDir, "public.git");
      await mkdir(privateRemote);
      await mkdir(publicRemote);
      await git(["init", "--bare", "-q", "-b", "main"], privateRemote);
      await git(["init", "--bare", "-q", "-b", "main"], publicRemote);
      await git(["remote", "add", "private", privateRemote]);
      await git(["remote", "add", "public", publicRemote]);
      await git(["push", "-q", "private", "main"]);
      await git(["push", "-q", "public", "main"]);

      const zeroSha = "0".repeat(40);
      const baseSha = await git(["rev-parse", "HEAD"]);

      // 4. 含假密钥的提交先推到 private，再以新分支推到 public 或直接推网址 -> 必须拦下
      await git(["checkout", "-q", "-b", "secret-branch"]);
      const secretSha = await commitFile("s4.txt", `token=${fakeToken}\n`, "only on private");
      await git(["push", "-q", "private", "secret-branch"]);

      const pushToPublic = await spawnCommand({
        bin: PRE_PUSH_HOOK,
        args: ["public", publicRemote],
        cwd: repoDir,
        env: baseEnv,
        stdin: `refs/heads/secret-branch ${secretSha} refs/heads/secret-branch ${zeroSha}\n`,
      });
      expect(pushToPublic.code, "已在 private 远端的提交推到 public 时应被拦").not.toBe(0);

      const pushToDirectUrl = await spawnCommand({
        bin: PRE_PUSH_HOOK,
        args: [publicRemote, publicRemote],
        cwd: repoDir,
        env: baseEnv,
        stdin: `refs/heads/secret-branch ${secretSha} refs/heads/secret-branch ${zeroSha}\n`,
      });
      expect(pushToDirectUrl.code, "直接推网址时应全扫并拦下").not.toBe(0);

      await git(["checkout", "-q", "main"]);

      // 5a. 提交作者名/邮箱含假私人词 -> 必须拦下
      await writeFile(join(repoDir, "clean5.txt"), "完全干净\n", "utf8");
      await git(["add", "clean5.txt"]);
      await git([
        "-c",
        "user.name=fake-host-alpha-88",
        "-c",
        "user.email=clean@example.invalid",
        "commit",
        "-q",
        "-m",
        "clean message",
      ]);
      const authorSha = await git(["rev-parse", "HEAD"]);
      const pushAuthor = await spawnCommand({
        bin: PRE_PUSH_HOOK,
        args: ["public", publicRemote],
        cwd: repoDir,
        env: baseEnv,
        stdin: `refs/heads/main ${authorSha} refs/heads/main ${baseSha}\n`,
      });
      expect(pushAuthor.code, "提交作者名含私人词应被拦").not.toBe(0);
      await git(["reset", "--hard", baseSha]);

      // 5b. 附注标签指向已有提交，但标签说明含假密钥 -> 必须拦下
      await git([
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "tag",
        "-a",
        "v-secret-msg",
        baseSha,
        "-m",
        `release note token=${fakeToken}`,
      ]);
      const tagMsgSha = await git(["rev-parse", "refs/tags/v-secret-msg"]);
      const pushTagMsg = await spawnCommand({
        bin: PRE_PUSH_HOOK,
        args: ["public", publicRemote],
        cwd: repoDir,
        env: baseEnv,
        stdin: `refs/tags/v-secret-msg ${tagMsgSha} refs/tags/v-secret-msg ${zeroSha}\n`,
      });
      expect(pushTagMsg.code, "附注标签说明含假密钥应被拦").not.toBe(0);

      // 5c. 标签直接指向含假密钥的 blob 对象 -> 必须拦下
      const blobRes = await spawnCommand({
        bin: realGitPath,
        args: ["hash-object", "-w", "--stdin"],
        cwd: repoDir,
        env: baseEnv,
        stdin: `token=${fakeToken}\n`,
      });
      expect(blobRes.code).toBe(0);
      const blobSha = blobRes.stdout.trim();
      await git([
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        "tag",
        "-a",
        "v-secret-blob",
        blobSha,
        "-m",
        "clean tag msg",
      ]);
      const tagBlobSha = await git(["rev-parse", "refs/tags/v-secret-blob"]);
      const pushTagBlob = await spawnCommand({
        bin: PRE_PUSH_HOOK,
        args: ["public", publicRemote],
        cwd: repoDir,
        env: baseEnv,
        stdin: `refs/tags/v-secret-blob ${tagBlobSha} refs/tags/v-secret-blob ${zeroSha}\n`,
      });
      expect(pushTagBlob.code, "直指含密钥 blob 对象的标签应被拦").not.toBe(0);

      // 4b. 分支 rebase 到远端已有 main 后强推：不应重复拦该远端 main 上已有的旧提交
      await git(["checkout", "-q", "-b", "feat-rebase", baseSha]);
      const oldBranchSha = await commitFile("r1.txt", "分支原提交\n", "feat old");
      await git(["push", "-q", "public", "feat-rebase"]);

      // 远端 public/main 新增一个含假私人词作者的旧提交（直接推上 public，模拟他人已合入）
      await git(["checkout", "-q", "main"]);
      await writeFile(join(repoDir, "upstream.txt"), "上游已合入\n", "utf8");
      await git(["add", "upstream.txt"]);
      await git([
        "-c",
        "user.name=fake-host-alpha-88",
        "-c",
        "user.email=clean@example.invalid",
        "commit",
        "-q",
        "-m",
        "already on public main",
      ]);
      await git(["push", "-q", "public", "main"]);

      // 把 feat-rebase 变基到新的 public/main 上（自身改动完全干净）再强推
      await git(["checkout", "-q", "feat-rebase"]);
      await git(["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "rebase", "-q", "main"]);
      const rebasedSha = await git(["rev-parse", "HEAD"]);
      const forcePushRebased = await spawnCommand({
        bin: PRE_PUSH_HOOK,
        args: ["public", publicRemote],
        cwd: repoDir,
        env: baseEnv,
        stdin: `refs/heads/feat-rebase ${rebasedSha} refs/heads/feat-rebase ${oldBranchSha}\n`,
      });
      expect(
        forcePushRebased.code,
        `rebase 后强推不应重扫远端 main 已有提交：${forcePushRebased.stderr}`,
      ).toBe(0);
    },
    E2E_TIMEOUT_MS,
  );

  it(
    "复现并拦截 PR #43 复查 3 处问题：跨行规则不被插行拉断、^ 锚定路径规则生效、TMPDIR 含 node_modules 不跳过（#51 复查）",
    async () => {
      const fakeToken = buildFakeGitHubToken();
      const fakeBearer = ["mySuper", "SecretToken", "1234567890", "abcd"].join("");
      const runPreCommit = (env: Record<string, string | undefined> = baseEnv) =>
        spawnCommand({
          bin: PRE_COMMIT_HOOK,
          args: [],
          cwd: repoDir,
          env,
        });

      // 1. 跨行规则（curl-auth-header 限 5 行）不应因规整副本插在原文中间拉长行距而漏检
      const curlScript = [
        "curl https://example.com \\",
        "  -X POST \\",
        '  -H "Accept: application/json" \\',
        '  -H "User-Agent: test" \\',
        `  -H "Authorization: Bearer ${fakeBearer}"`,
        "",
      ].join("\n");
      await writeFile(join(repoDir, "req.sh"), curlScript, "utf8");
      await git(["add", "req.sh"]);
      const resMultiLine = await runPreCommit();
      expect(resMultiLine.code, "5 行 curl-auth-header 应被拦").not.toBe(0);
      expect(resMultiLine.stderr).toContain("curl-auth-header");
      expect(resMultiLine.stderr).not.toContain(fakeBearer);
      await git(["reset", "-q", "HEAD", "--", "req.sh"]);
      await rm(join(repoDir, "req.sh"));

      // 2. 以 ^ 开头的路径规则（^config/secret\.txt$）必须对得上仓库相对路径
      const anchoredPriv = join(tempDir, "anchored-priv.toml");
      await writeFile(
        anchoredPriv,
        `[[rules]]\nid = "anchored-secret-path"\npath = '''^config/secret\\.txt$'''\n`,
        "utf8",
      );
      await mkdir(join(repoDir, "config"), { recursive: true });
      await writeFile(join(repoDir, "config", "secret.txt"), "干净内容\n", "utf8");
      await git(["add", "config/secret.txt"]);
      const resAnchored = await runPreCommit({
        ...baseEnv,
        ORCA_BOARD_PRIVATE_GITLEAKS: anchoredPriv,
      });
      expect(resAnchored.code, "^ 锚定路径规则应命中 config/secret.txt").not.toBe(0);
      expect(resAnchored.stderr).toContain("anchored-secret-path");
      await git(["reset", "-q", "HEAD", "--", "config/secret.txt"]);
      await rm(join(repoDir, "config"), { recursive: true, force: true });

      // 3. TMPDIR 路径含 gitleaks 默认放行片段（如 node_modules）时，不得让整批文件被跳过
      const nmTmpDir = join(tempDir, "node_modules", "tmp");
      await mkdir(nmTmpDir, { recursive: true });
      await writeFile(join(repoDir, "s.txt"), `token=${fakeToken}\n`, "utf8");
      await git(["add", "s.txt"]);
      const resNmTmp = await runPreCommit({
        ...baseEnv,
        TMPDIR: nmTmpDir,
      });
      expect(resNmTmp.code, "TMPDIR 含 node_modules 时仍应拦下假密钥").not.toBe(0);
      expect(resNmTmp.stderr).toContain("github-pat");

      // 4. 即使同一次暂存里同时加入 .gitleaksignore 试图放行 s.txt，仍必须拦下
      await writeFile(join(repoDir, ".gitleaksignore"), "s.txt:github-pat:1\n", "utf8");
      await git(["add", ".gitleaksignore"]);
      const resStagedIgnore = await runPreCommit();
      expect(resStagedIgnore.code, "同提交里暂存 .gitleaksignore 不得放行 s.txt").not.toBe(0);
      expect(resStagedIgnore.stderr).toContain("github-pat");
    },
    E2E_TIMEOUT_MS,
  );
});
