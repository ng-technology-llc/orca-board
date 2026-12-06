import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import {
  normalizeLineForScan,
  parseDiffAddedLines,
  scanLinesWithGitleaks,
} from "./guard-shared.ts";
import { createIsolatedToolBin, spawnCommand } from "./guard-test-helpers.ts";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const SOLE_GITLEAKS_RUNNER = "tools/guard/gitleaks-runner.ts";
const TS_DIRECT_SPAWN_RE =
  /\b(?:spawn|spawnSync|exec|execSync|execFile|execFileSync)\s*\(\s*[^,)]*gitleaks/i;
const SHELL_SCAN_RE =
  /(?:^|[\s"'=/])gitleaks["']?\s+(?:--?[A-Za-z0-9-]+(?:=\S+)?\s+)*(git|stdin|dir|detect|protect)\b/;

interface RepoFileEntry {
  readonly path: string;
  readonly content: string;
}

function checkSoleRunnerFile(content: string): readonly string[] {
  const issues: string[] = [];
  if (!content.includes("--ignore-gitleaks-allow")) {
    issues.push(`${SOLE_GITLEAKS_RUNNER} 缺少 --ignore-gitleaks-allow`);
  }
  if (/subcommand:\s*"git"/.test(content)) {
    issues.push(
      `${SOLE_GITLEAKS_RUNNER} 不得再调用 gitleaks git（应改用 git 提取 + gitleaks stdin）`,
    );
  }
  return issues;
}

function checkShellFile(file: RepoFileEntry): readonly string[] {
  const issues: string[] = [];
  const joined = file.content.replace(/\\\r?\n/g, " ");
  for (const [idx, rawLine] of joined.split(/\r?\n/).entries()) {
    const trimmed = rawLine.trim();
    if (trimmed.length === 0 || trimmed.startsWith("#")) continue;
    if (SHELL_SCAN_RE.test(trimmed)) {
      issues.push(
        `${file.path}:${String(idx + 1)} 直接调用了 gitleaks 扫描，请统一经 tools/guard-shared.ts`,
      );
    }
  }
  return issues;
}

/**
 * 校验仓库内所有非测试、非文档文件：
 * 1) 只有 tools/guard/gitleaks-runner.ts 可以调用 gitleaks，且必须带 --ignore-gitleaks-allow；
 * 2) 其它脚本、钩子、工作流和 TS 源码不得绕过统一入口直接调用 gitleaks 扫描。
 */
function findDirectGitleaksScanViolations(
  files: readonly RepoFileEntry[],
): readonly string[] {
  const violations: string[] = [];
  for (const file of files) {
    if (file.path.endsWith(".md") || file.path.endsWith(".test.ts")) continue;
    if (file.path === SOLE_GITLEAKS_RUNNER) {
      violations.push(...checkSoleRunnerFile(file.content));
      continue;
    }
    if (file.path.endsWith(".ts")) {
      if (TS_DIRECT_SPAWN_RE.test(file.content)) {
        violations.push(
          `${file.path} 直接调用了 gitleaks，请统一经 tools/guard-shared.ts`,
        );
      }
      continue;
    }
    violations.push(...checkShellFile(file));
  }
  return violations;
}

it("检查函数能识别违规的 TS 直接调用和 shell/工作流直接调用，同时放行非扫描命令", () => {
  const bad = findDirectGitleaksScanViolations([
    { path: SOLE_GITLEAKS_RUNNER, content: 'const args = ["stdin"];' },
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
  expect(bad.join("\n")).toContain(SOLE_GITLEAKS_RUNNER);
  expect(bad.join("\n")).toContain("tools/other.ts");
  expect(bad.join("\n")).toContain(".githooks/pre-commit");
  expect(bad.join("\n")).toContain(".github/workflows/extra.yml");
  expect(bad.join("\n")).not.toContain("install-gitleaks.sh");
  expect(bad.join("\n")).not.toContain("docs/note.md");
});

it("仓库全部跟踪与新增源码文件都统一经唯一入口调用 gitleaks", async () => {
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
