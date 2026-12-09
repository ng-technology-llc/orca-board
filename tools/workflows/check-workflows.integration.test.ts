import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import { checkWorkflows } from "./check-workflows.ts";
import { spawnCommand } from "../testing/fixtures/guard-runner.ts";
import {
  resolveActionlintBinary,
  runActionlintOnFiles,
} from "./actionlint-runner.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../..");
const CHECK_WORKFLOWS_CLI = join(REPO_ROOT, "tools", "workflows", "check-workflows.ts");
const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

it("本仓库所有 .github/workflows/*.yml 均通过 actionlint 与策略守卫检查", async () => {
  const result = await checkWorkflows({ cwd: REPO_ROOT });
  expect(result.ok, JSON.stringify(result.violations, null, 2)).toBe(true);
  expect(result.checkedFiles).toBeGreaterThanOrEqual(4);
  expect(result.pullRequestTargetWorkflows).toEqual([
    ".github/workflows/pr-policy-guard.yml",
  ]);
});

it("反例：会导致 GitHub Actions startup_failure 的语法/触发器/表达式错与未登记 pull_request_target 均被真实拦下", async () => {
  const actionlintBin = await resolveActionlintBinary({ cwd: REPO_ROOT });
  const dir = await mkdtemp(join(tmpdir(), "orca-wf-check-"));
  tempDirs.push(dir);
  const workflowsDir = join(dir, ".github", "workflows");
  await mkdir(workflowsDir, { recursive: true });

  const brokenWorkflow = [
    "name: broken-startup",
    "on:",
    "  pull_request_target:",
    "    types: [opened, not_a_real_type]",
    "permissions:",
    "  contents: read",
    "jobs:",
    "  broken:",
    "    if: ${{ github.event_name == }}",
    "    steps:",
    "      - run: echo hi",
    "",
  ].join("\n");
  const relPath = ".github/workflows/broken.yml";
  await writeFile(join(dir, relPath), brokenWorkflow, "utf8");

  const result = await checkWorkflows({
    cwd: dir,
    actionlintBin,
    workflowFiles: [{ path: relPath, content: brokenWorkflow }],
  });
  expect(result.ok).toBe(false);
  const rules = result.violations.map((v) => v.rule);
  expect(rules).toContain("pull-request-target-registration");
  expect(rules.some((r) => r.startsWith("actionlint/"))).toBe(true);
});

it("审计 #2 复现：缺少、错版或假二进制（/bin/true）actionlint 一律报错，且隔离外部 shellcheck 环境漂移", async () => {
  const dir = await mkdtemp(join(tmpdir(), "orca-wf-bin-"));
  tempDirs.push(dir);

  await expect(
    resolveActionlintBinary({ cwd: dir, env: { PATH: "" } }),
  ).rejects.toThrow(/install-actionlint\.sh/u);

  const wrongVerBin = join(dir, "fake-old-actionlint");
  await writeFile(wrongVerBin, "#!/usr/bin/env bash\necho 1.6.0\n", "utf8");
  await chmod(wrongVerBin, 0o755);
  await expect(
    resolveActionlintBinary({ cwd: dir, explicitBin: wrongVerBin }),
  ).rejects.toThrow(/版本不匹配|1\.7\.12/u);

  const workflowsDir = join(dir, ".github", "workflows");
  await mkdir(workflowsDir, { recursive: true });
  const sampleRel = ".github/workflows/sample.yml";
  await writeFile(
    join(dir, sampleRel),
    "name: sample\non: push\npermissions:\n  contents: read\njobs:\n  ok:\n    runs-on: ubuntu-24.04\n    steps:\n      - run: echo $UNQUOTED_VAR\n",
    "utf8",
  );

  await expect(
    runActionlintOnFiles({
      cwd: dir,
      workflowPaths: [sampleRel],
      actionlintBin: "/bin/true",
    }),
  ).rejects.toThrow(/版本|空输出|无效|actionlint/u);

  const emptyStdoutFake = join(dir, "fake-empty-actionlint");
  await writeFile(
    emptyStdoutFake,
    '#!/usr/bin/env bash\nif [ "$1" = "-version" ]; then echo 1.7.12; exit 0; fi\nexit 0\n',
    "utf8",
  );
  await chmod(emptyStdoutFake, 0o755);
  await expect(
    runActionlintOnFiles({
      cwd: dir,
      workflowPaths: [sampleRel],
      actionlintBin: emptyStdoutFake,
    }),
  ).rejects.toThrow(/合法 JSON 空数组/u);

  const realBin = await resolveActionlintBinary({ cwd: REPO_ROOT });
  const isolatedViolations = await runActionlintOnFiles({
    cwd: dir,
    workflowPaths: [sampleRel],
    actionlintBin: realBin,
  });
  expect(
    isolatedViolations.some((v) => v.rule === "actionlint/shellcheck"),
  ).toBe(false);
});

it("审计 #3 复现：CLI 拒绝未知参数，且工作流目录中的软链接或含 NUL 字节文件不得静默跳过", async () => {
  const badArgRes = await spawnCommand({
    bin: process.execPath,
    args: [CHECK_WORKFLOWS_CLI, "--verify-github-policies"],
    cwd: REPO_ROOT,
    env: process.env,
  });
  expect(badArgRes.code).toBe(1);
  expect(badArgRes.stderr).toContain("--verify-github-policies");

  const dir = await mkdtemp(join(tmpdir(), "orca-wf-badfile-"));
  tempDirs.push(dir);
  const gitInit = await spawnCommand({
    bin: "git",
    args: ["init", "-b", "main"],
    cwd: dir,
    env: process.env,
  });
  expect(gitInit.code, gitInit.stderr).toBe(0);

  const workflowsDir = join(dir, ".github", "workflows");
  await mkdir(workflowsDir, { recursive: true });
  await writeFile(join(dir, "target.yml"), "name: x\n", "utf8");
  await symlink(join(dir, "target.yml"), join(workflowsDir, "link.yml"));
  await writeFile(
    join(workflowsDir, "nul.yml"),
    Buffer.from("name: bad\0\non: push\n"),
  );

  const result = await checkWorkflows({ cwd: dir, skipActionlint: true });
  expect(result.ok).toBe(false);
  expect(result.violations.map((v) => v.path)).toContain(
    ".github/workflows/link.yml",
  );
  expect(result.violations.map((v) => v.path)).toContain(
    ".github/workflows/nul.yml",
  );
});

it("二次审计集成复现：真实 actionlint 1.7.12 放行的 '}}' 表达式截断与 git clone/引号子命令组合绕过必须被 checkWorkflows 拦下", async () => {
  const actionlintBin = await resolveActionlintBinary({ cwd: REPO_ROOT });
  const dir = await mkdtemp(join(tmpdir(), "orca-wf-audit2-"));
  tempDirs.push(dir);
  const workflowsDir = join(dir, ".github", "workflows");
  await mkdir(workflowsDir, { recursive: true });

  const bypassWorkflow = [
    "name: guard",
    "on:",
    "  pull_request_target:",
    "    types: [opened]",
    "permissions:",
    "  contents: read",
    "jobs:",
    "  guard:",
    "    runs-on: ubuntu-24.04",
    "    steps:",
    "      - env:",
    "          ADMIN_TOKEN: ${{ '}}' != '' && secrets.ADMIN_PAT || '' }}",
    "        run: |",
    "          git clone https://github.com/ng-technology-llc/orca-board.git pr-src",
    '          git -C pr-src "fetch" origin pull/${{ github.event.pull_request.number }}/head',
    '          git -C pr-src "checkout" FETCH_HEAD',
    "          bash pr-src/run-untrusted.sh",
    "",
  ].join("\n");
  const relPath = ".github/workflows/pr-policy-guard.yml";
  await writeFile(join(dir, relPath), bypassWorkflow, "utf8");

  const result = await checkWorkflows({
    cwd: dir,
    actionlintBin,
    workflowFiles: [{ path: relPath, content: bypassWorkflow }],
  });
  expect(result.ok).toBe(false);
  const rules = result.violations.map((v) => v.rule);
  expect(rules).toContain("pull-request-target-disallowed-secret");
  expect(rules).toContain("pull-request-target-disallowed-run-command");
});
