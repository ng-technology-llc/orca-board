import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import { checkWorkflows } from "./check-workflows.ts";
import { resolveActionlintBinary } from "./workflows/actionlint-runner.ts";

const REPO_ROOT = resolve(import.meta.dirname, "..");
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

it("缺少 actionlint 时绝不静默放行，明确报错提示安装", async () => {
  const dir = await mkdtemp(join(tmpdir(), "orca-wf-nobin-"));
  tempDirs.push(dir);
  await expect(
    resolveActionlintBinary({
      cwd: dir,
      env: { PATH: "" },
    }),
  ).rejects.toThrow(/install-actionlint\.sh/u);
});
