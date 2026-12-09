import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";
import { scanLinesWithGitleaks } from "../../guard-shared.ts";
import { createIsolatedToolBin, spawnCommand } from "../../testing/fixtures/guard-runner.ts";
import { HUB_BOUNDARY_FILES } from "../../hub-boundary/manifest.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");
const SOLE_GITLEAKS_RUNNER = HUB_BOUNDARY_FILES.leakScanGitleaksRunner;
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
          `${file.path} 直接调用了 gitleaks，请统一经 @orca-board/leak-scan`,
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

it("scanLinesWithGitleaks 配合规范化能拦下带句末标点的私人词域名", async () => {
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
