import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseJson } from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { spawnCommand } from "../../testing/fixtures/guard-runner.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");
const PR_GUARD_SCRIPT = join(REPO_ROOT, "tools", "check-pr-guard.ts");
const tempDirs: string[] = [];

const JsonObjSchema = z.record(z.string(), z.unknown());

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

function runNode(
  args: readonly string[],
): Promise<{ readonly code: number | null; readonly stdout: string; readonly stderr: string }> {
  return spawnCommand({
    bin: process.execPath,
    args,
    cwd: REPO_ROOT,
    env: process.env,
  });
}

async function prepareBaseWithoutCatalogEntryAndPrAddingIt(repoDir: string): Promise<void> {
  const wsPath = join(repoDir, "pnpm-workspace.yaml");
  const contractPkgPath = join(repoDir, "packages/contract/package.json");
  const originalWs = await readFile(wsPath, "utf8");
  const originalContractPkg = await readFile(contractPkgPath, "utf8");

  // demo-main：尚未在 catalog 登记 @orpc/contract，packages/contract 尚未依赖它
  const baseWs = originalWs.replace('  "@orpc/contract": "1.16.4"\n', "");
  expect(baseWs).not.toBe(originalWs);
  await writeFile(wsPath, baseWs, "utf8");

  const basePkgObj = parseJson(originalContractPkg, JsonObjSchema);
  basePkgObj["dependencies"] = { zod: "catalog:" };
  await writeFile(contractPkgPath, `${JSON.stringify(basePkgObj, null, 2)}\n`, "utf8");
  await runGit(repoDir, ["add", "-A"]);
  await runGit(repoDir, ["commit", "-m", "demo-main without @orpc/contract catalog entry"]);

  // feat/76-catalog-dep：模拟 PR #74/#76 往 catalog 新增精确版本条目并在子包 package.json 声明 catalog: 依赖
  await runGit(repoDir, ["checkout", "-b", "feat/76-catalog-dep", "demo-main"]);
  await writeFile(wsPath, originalWs, "utf8");
  await writeFile(contractPkgPath, originalContractPkg, "utf8");
  await runGit(repoDir, ["add", "-A"]);
  await runGit(repoDir, ["commit", "-m", "add @orpc/contract to catalog and contract deps"]);
}

async function prepareRootPkgTamperBranch(repoDir: string): Promise<void> {
  await runGit(repoDir, ["checkout", "-b", "feat/root-pkg-bypass", "demo-main"]);
  const rootPkgPath = join(repoDir, "package.json");
  const rootPkg = parseJson(await readFile(rootPkgPath, "utf8"), JsonObjSchema);
  rootPkg["pnpm"] = { overrides: { eslint: "file:./fake-eslint" } };
  await writeFile(rootPkgPath, `${JSON.stringify(rootPkg, null, 2)}\n`, "utf8");
  await runGit(repoDir, ["add", "-A"]);
  await runGit(repoDir, ["commit", "-m", "tamper root package.json"]);
}

async function verifyRootPkgTamperBlocked(repoDir: string): Promise<void> {
  const tamperRes = await runNode([
    PR_GUARD_SCRIPT,
    "evaluate-local",
    "--cwd",
    repoDir,
    "--base",
    "demo-main",
    "--head",
    "feat/root-pkg-bypass",
    "--pr-body",
    "Closes #55",
    "--issue-labels-json",
    JSON.stringify([{ number: 55, labels: ["ready-for-agent"] }]),
  ]);
  expect(tamperRes.code).toBe(1);
  expect(tamperRes.stderr).toContain("[package.json]");

  await runGit(repoDir, ["checkout", "feat/root-pkg-bypass"]);
  const restoreRootRes = await runNode([
    PR_GUARD_SCRIPT,
    "sync-base-config",
    "--cwd",
    repoDir,
    "--base",
    "demo-main",
  ]);
  expect(restoreRootRes.code, restoreRootRes.stderr).toBe(0);
  expect(await readFile(join(repoDir, "package.json"), "utf8")).not.toContain("fake-eslint");
}

async function verifyCatalogPrAndPnpmInstall(repoDir: string): Promise<string> {
  await runGit(repoDir, ["checkout", "feat/76-catalog-dep"]);
  const evalOk = await runNode([
    PR_GUARD_SCRIPT,
    "evaluate-local",
    "--cwd",
    repoDir,
    "--base",
    "demo-main",
    "--head",
    "feat/76-catalog-dep",
    "--pr-body",
    "Closes #55",
    "--issue-labels-json",
    JSON.stringify([{ number: 55, labels: ["ready-for-agent"] }]),
  ]);
  expect(evalOk.code, evalOk.stderr).toBe(0);
  expect(evalOk.stdout).toContain("mode=normal");

  const syncOk = await runNode([
    PR_GUARD_SCRIPT,
    "sync-base-config",
    "--cwd",
    repoDir,
    "--base",
    "demo-main",
  ]);
  expect(syncOk.code, syncOk.stderr).toBe(0);
  expect(await readFile(join(repoDir, "eslint.config.ts"), "utf8")).toContain("main-sync-marker");
  expect(await readFile(join(repoDir, "pnpm-workspace.yaml"), "utf8")).toContain(
    '"@orpc/contract": "1.16.4"',
  );

  const installRes = await spawnCommand({
    bin: "pnpm",
    args: ["install", "--offline", "--frozen-lockfile", "--force", "--reporter=silent"],
    cwd: repoDir,
    env: process.env,
  });
  expect(installRes.code, `${installRes.stdout}\n${installRes.stderr}`).toBe(0);
  const installedPkg = await stat(
    join(repoDir, "packages/contract/node_modules/@orpc/contract/package.json"),
  );
  expect(installedPkg.isFile()).toBe(true);
  return runGit(repoDir, ["config", "--get", "core.hooksPath"]);
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

it("端到端演示：模拟 PR #74/#76 往 catalog 新增精确版本依赖，sync-base-config 后真跑 pnpm install 全通，同时拦下篡改根 package.json", async () => {
  const repoDir = await mkdtemp(join(tmpdir(), "orca-catalog-e2e-"));
  tempDirs.push(repoDir);
  await runGit(repoDir, ["clone", "--local", "--no-hardlinks", REPO_ROOT, repoDir]);
  await runGit(repoDir, ["checkout", "-B", "demo-main"]);
  await prepareBaseWithoutCatalogEntryAndPrAddingIt(repoDir);
  await prepareRootPkgTamperBranch(repoDir);

  await runGit(repoDir, ["checkout", "demo-main"]);
  const eslintPath = join(repoDir, "eslint.config.ts");
  await writeFile(eslintPath, `${await readFile(eslintPath, "utf8")}// main-sync-marker\n`, "utf8");
  await runGit(repoDir, ["add", "-A"]);
  await runGit(repoDir, ["commit", "-m", "advance main eslint"]);

  await verifyRootPkgTamperBlocked(repoDir);
  const hooksPath = await verifyCatalogPrAndPnpmInstall(repoDir);
  expect(hooksPath).toBe(".githooks");
});
