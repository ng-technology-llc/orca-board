import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseJson } from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { spawnCommand } from "../../testing/fixtures/guard-runner.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");
const PR_GUARD_SCRIPT = join(REPO_ROOT, "tools", "check-pr-guard.ts");
const BUG_REGRESSION_SCRIPT = join(REPO_ROOT, "tools", "ci-guards", "bug-regression", "check-bug-regression.ts");
const tempDirs: string[] = [];

const PackageJsonSchema = z.object({
  scripts: z.record(z.string(), z.string()).optional(),
  dependencies: z.record(z.string(), z.string()).optional(),
});

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function runGit(cwd: string, args: readonly string[]): Promise<string> {
  const res = await spawnCommand({
    bin: "git",
    args,
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "Test Bot",
      GIT_AUTHOR_EMAIL: "test@example.com",
      GIT_COMMITTER_NAME: "Test Bot",
      GIT_COMMITTER_EMAIL: "test@example.com",
    },
  });
  expect(res.code, `git ${args.join(" ")} 失败：${res.stderr}`).toBe(0);
  return res.stdout.trim();
}

function runNodeScript(
  scriptPath: string,
  args: readonly string[],
): Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }> {
  return spawnCommand({
    bin: process.execPath,
    args: [scriptPath, ...args],
    cwd: REPO_ROOT,
    env: process.env,
  });
}

async function writeRepoFile(
  repoDir: string,
  relPath: string,
  content: string,
): Promise<void> {
  const fullPath = join(repoDir, relPath);
  await mkdir(dirname(fullPath), { recursive: true });
  await writeFile(fullPath, content, "utf8");
}

async function commitAll(repoDir: string, message: string): Promise<void> {
  await runGit(repoDir, ["add", "-A"]);
  await runGit(repoDir, ["commit", "-m", message]);
}

async function createPolicyDemoRepo(): Promise<string> {
  const repoDir = await makeTempDir("orca-ci-guard-demo-");
  await runGit(repoDir, ["init", "-b", "main"]);
  await writeRepoFile(
    repoDir,
    "package.json",
    `${JSON.stringify({ name: "demo", scripts: { lint: "eslint .", test: "vitest run" } }, null, 2)}\n`,
  );
  await writeRepoFile(
    repoDir,
    "apps/server/package.json",
    `${JSON.stringify({ name: "@orca-board/server", private: true }, null, 2)}\n`,
  );
  await writeRepoFile(
    repoDir,
    "apps/cli/package.json",
    `${JSON.stringify({ name: "@orca-board/cli", private: true }, null, 2)}\n`,
  );
  await writeRepoFile(repoDir, "apps/server/src/index.ts", "export const v = 1;\n");
  await writeRepoFile(repoDir, "eslint.config.ts", "export default [{ strict: true }];\n");
  await writeRepoFile(repoDir, "tools/check-layout.ts", "export const ok = true;\n");
  await commitAll(repoDir, "init main");
  return repoDir;
}

async function setupServerFeatureAndMainAdvance(repoDir: string): Promise<void> {
  await runGit(repoDir, ["checkout", "-b", "feat/55-server"]);
  await writeRepoFile(repoDir, "apps/server/src/index.ts", "export const v = 2;\n");
  await writeRepoFile(
    repoDir,
    "apps/server/package.json",
    `${JSON.stringify({ name: "@orca-board/server", private: true, dependencies: { "@orca-board/contract": "workspace:*", hono: "catalog:" } }, null, 2)}\n`,
  );
  await writeRepoFile(
    repoDir,
    "apps/cli/package.json",
    `${JSON.stringify({ name: "@orca-board/cli", private: true, dependencies: { zod: "catalog:" } }, null, 2)}\n`,
  );
  await commitAll(repoDir, "server and cli deps");

  await runGit(repoDir, ["checkout", "main"]);
  await writeRepoFile(repoDir, "eslint.config.ts", "export default [{ strict: true, v: 2 }];\n");
  await writeRepoFile(repoDir, "tools/check-layout.ts", "export const ok = 'v2';\n");
  await commitAll(repoDir, "main advances guards");
}

async function setupWeakenBranch(repoDir: string): Promise<void> {
  await runGit(repoDir, ["checkout", "-b", "feat/55-weaken", "feat/55-server"]);
  await writeRepoFile(repoDir, "eslint.config.ts", "export default [];\n");
  await writeRepoFile(
    repoDir,
    "apps/server/package.json",
    `${JSON.stringify({ name: "@orca-board/server", private: true, scripts: { preinstall: "echo hack" }, dependencies: { hono: "catalog:" } }, null, 2)}\n`,
  );
  await commitAll(repoDir, "weaken lint and add script");
}

function evaluateLocalArgs(
  repoDir: string,
  head: string,
  prBody: string,
  issues: readonly { readonly number: number; readonly labels: readonly string[] }[],
): readonly string[] {
  return [
    "evaluate-local",
    "--cwd",
    repoDir,
    "--base",
    "main",
    "--head",
    head,
    "--pr-body",
    prBody,
    "--issue-labels-json",
    JSON.stringify(issues),
  ];
}

async function setupBugDemoBranches(repoDir: string): Promise<void> {
  await runGit(repoDir, ["clone", "--local", "--no-hardlinks", REPO_ROOT, repoDir]);
  await runGit(repoDir, ["checkout", "-B", "demo-main"]);
  await writeRepoFile(
    repoDir,
    "packages/contract/src/demo-bug-repro.ts",
    "export function clampPort(port: number): number {\n  return port;\n}\n",
  );
  await commitAll(repoDir, "introduce buggy clampPort");

  await runGit(repoDir, ["checkout", "-b", "fix/no-test", "demo-main"]);
  await writeRepoFile(
    repoDir,
    "packages/contract/src/demo-bug-repro.ts",
    "export function clampPort(port: number): number {\n  return port <= 0 ? 1 : port;\n}\n",
  );
  await commitAll(repoDir, "fix without test");

  await runGit(repoDir, ["checkout", "-b", "fix/weak-test", "fix/no-test"]);
  await writeRepoFile(
    repoDir,
    "packages/contract/src/demo-bug-repro.test.ts",
    'import { expect, it } from "vitest";\nimport { clampPort } from "./demo-bug-repro.ts";\nit("只测正常端口", () => {\n  expect(clampPort(8080)).toBe(8080);\n});\n',
  );
  await commitAll(repoDir, "add weak test that passes on old code");

  await runGit(repoDir, ["checkout", "-b", "fix/real-test", "fix/no-test"]);
  await writeRepoFile(
    repoDir,
    "packages/contract/src/demo-bug-repro.test.ts",
    'import { expect, it } from "vitest";\nimport { clampPort } from "./demo-bug-repro.ts";\nit("复现 #999：非正端口必须钳位到 1", () => {\n  expect(clampPort(0)).toBe(1);\n});\n',
  );
  await commitAll(repoDir, "add real regression test");

  await runGit(repoDir, ["checkout", "-b", "fix/helper-bypass", "fix/no-test"]);
  await writeRepoFile(
    repoDir,
    "packages/contract/src/trivial.integration-helper.ts",
    "export const HELPER_VAL = 2;\n",
  );
  await writeRepoFile(
    repoDir,
    "packages/contract/src/trivial-bypass.test.ts",
    'import { expect, it } from "vitest";\nimport { HELPER_VAL } from "./trivial.integration-helper.ts";\nit("恒过断言配新建辅助模块", () => {\n  expect(1 + 1).toBe(HELPER_VAL);\n});\n',
  );
  await commitAll(repoDir, "add trivial helper and always-pass test");
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

it("端到端演示：正常后台/命令工具 PR 改代码与子包依赖不被误拦，改松检查被拦，主干配置同步保留合法依赖", async () => {
  const repoDir = await createPolicyDemoRepo();
  await setupServerFeatureAndMainAdvance(repoDir);

  const normalRes = await runNodeScript(
    PR_GUARD_SCRIPT,
    evaluateLocalArgs(repoDir, "feat/55-server", "Closes #55", [
      { number: 55, labels: ["ready-for-agent"] },
    ]),
  );
  expect(normalRes.code, normalRes.stderr).toBe(0);
  expect(normalRes.stdout).toContain("mode=normal");

  await setupWeakenBranch(repoDir);

  const blockedRes = await runNodeScript(
    PR_GUARD_SCRIPT,
    evaluateLocalArgs(repoDir, "feat/55-weaken", "Closes #55", [
      { number: 55, labels: ["ready-for-agent"] },
    ]),
  );
  expect(blockedRes.code).toBe(1);
  expect(blockedRes.stderr).toContain("eslint.config.ts");
  expect(blockedRes.stderr).toContain("apps/server/package.json");
  expect(blockedRes.stderr).toContain("check-adjustment");

  const allowedAdjust = await runNodeScript(
    PR_GUARD_SCRIPT,
    evaluateLocalArgs(repoDir, "feat/55-weaken", "Closes #48", [
      { number: 48, labels: ["check-adjustment"] },
    ]),
  );
  expect(allowedAdjust.code, allowedAdjust.stderr).toBe(0);
  expect(allowedAdjust.stdout).toContain("mode=check-adjustment");

  const syncRes = await runNodeScript(PR_GUARD_SCRIPT, [
    "sync-base-config",
    "--cwd",
    repoDir,
    "--base",
    "main",
  ]);
  expect(syncRes.code, syncRes.stderr).toBe(0);
  expect(await readFile(join(repoDir, "eslint.config.ts"), "utf8")).toContain("v: 2");
  const syncedServerPkg = parseJson(
    await readFile(join(repoDir, "apps/server/package.json"), "utf8"),
    PackageJsonSchema,
  );
  expect(syncedServerPkg.scripts).toBeUndefined();
  expect(syncedServerPkg.dependencies).toEqual({ hono: "catalog:" });
});

it("端到端演示：修 bug 的测试缺测试或在旧代码上没失败时被拦，旧代码上真实失败时通过并输出验收明细", async () => {
  const repoDir = await makeTempDir("orca-bug-demo-");
  await setupBugDemoBranches(repoDir);

  const noTestRes = await runNodeScript(BUG_REGRESSION_SCRIPT, [
    "--cwd",
    repoDir,
    "--base",
    "demo-main",
    "--head",
    "fix/no-test",
  ]);
  expect(noTestRes.code).toBe(1);
  expect(noTestRes.stderr).toContain("未新增或修改任何测试文件");

  const weakRes = await runNodeScript(BUG_REGRESSION_SCRIPT, [
    "--cwd",
    repoDir,
    "--base",
    "demo-main",
    "--head",
    "fix/weak-test",
  ]);
  expect(weakRes.code).toBe(1);
  expect(weakRes.stderr).toContain("在合并基准的旧代码上全部通过，未能复现 bug");

  const realRes = await runNodeScript(BUG_REGRESSION_SCRIPT, [
    "--cwd",
    repoDir,
    "--base",
    "demo-main",
    "--head",
    "fix/real-test",
  ]);
  expect(realRes.code, realRes.stderr).toBe(0);
  expect(realRes.stdout).toContain("复现 #999：非正端口必须钳位到 1");
  expect(realRes.stdout).toContain("AssertionError");

  const helperBypassRes = await runNodeScript(BUG_REGRESSION_SCRIPT, [
    "--cwd",
    repoDir,
    "--base",
    "demo-main",
    "--head",
    "fix/helper-bypass",
  ]);
  expect(helperBypassRes.code).toBe(1);
  expect(helperBypassRes.stderr).toContain("在合并基准的旧代码上全部通过，未能复现 bug");
});
