import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseJson } from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { spawnCommand } from "./guard-test-helpers.ts";

const REPO_ROOT = resolve(import.meta.dirname, "..");
const PR_GUARD_SCRIPT = join(REPO_ROOT, "tools", "check-pr-guard.ts");
const tempDirs: string[] = [];

const RootPkgSchema = z.record(z.string(), z.unknown());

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

async function prepareCatalogPrBranch(repoDir: string): Promise<void> {
  await runGit(repoDir, ["checkout", "-b", "feat/76-catalog-dep", "demo-main"]);

  const wsPath = join(repoDir, "pnpm-workspace.yaml");
  const wsRaw = await readFile(wsPath, "utf8");
  const wsNext = wsRaw.replace(
    '  "zod": "4.6.7"',
    '  "ansi-styles": "4.3.0"\n  "zod": "4.6.7"',
  );
  await writeFile(wsPath, wsNext, "utf8");

  const serverPkgPath = join(repoDir, "apps/server/package.json");
  const serverPkg = parseJson(await readFile(serverPkgPath, "utf8"), RootPkgSchema);
  serverPkg["dependencies"] = { "ansi-styles": "catalog:" };
  await writeFile(serverPkgPath, `${JSON.stringify(serverPkg, null, 2)}\n`, "utf8");

  const lockPath = join(repoDir, "pnpm-lock.yaml");
  const lockRaw = await readFile(lockPath, "utf8");
  const lockWithCatalog = lockRaw
    .replace(
      "    zod:\n      specifier: 4.6.7\n      version: 4.6.7",
      "    ansi-styles:\n      specifier: 4.3.0\n      version: 4.3.0\n    zod:\n      specifier: 4.6.7\n      version: 4.6.7",
    )
    .replace(
      "  apps/server: {}",
      "  apps/server:\n    dependencies:\n      ansi-styles:\n        specifier: 'catalog:'\n        version: 4.3.0",
    );
  await writeFile(lockPath, lockWithCatalog, "utf8");

  await runGit(repoDir, ["add", "-A"]);
  await runGit(repoDir, ["commit", "-m", "add catalog dep ansi-styles to apps/server"]);
}

async function prepareRootPkgTamperBranch(repoDir: string): Promise<void> {
  await runGit(repoDir, ["checkout", "-b", "feat/root-pkg-bypass", "demo-main"]);
  const rootPkgPath = join(repoDir, "package.json");
  const rootPkg = parseJson(await readFile(rootPkgPath, "utf8"), RootPkgSchema);
  rootPkg["pnpm"] = { overrides: { eslint: "file:./fake-eslint" } };
  await writeFile(rootPkgPath, `${JSON.stringify(rootPkg, null, 2)}\n`, "utf8");
  await runGit(repoDir, ["add", "-A"]);
  await runGit(repoDir, ["commit", "-m", "tamper root package.json"]);
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true });
    }
  }
});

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
    '"ansi-styles": "4.3.0"',
  );

  const installRes = await spawnCommand({
    bin: "pnpm",
    args: ["install", "--offline", "--frozen-lockfile", "--force", "--reporter=silent"],
    cwd: repoDir,
    env: process.env,
  });
  expect(installRes.code, `${installRes.stdout}\n${installRes.stderr}`).toBe(0);
  const installedPkg = await stat(join(repoDir, "apps/server/node_modules/ansi-styles/package.json"));
  expect(installedPkg.isFile()).toBe(true);
  return runGit(repoDir, ["config", "--get", "core.hooksPath"]);
}

it("端到端演示：模拟 PR #74/#76 往 catalog 新增精确版本依赖，sync-base-config 后真跑 pnpm install 全通，同时拦下篡改根 package.json", async () => {
  const repoDir = await mkdtemp(join(tmpdir(), "orca-catalog-e2e-"));
  tempDirs.push(repoDir);
  await runGit(repoDir, ["clone", "--local", "--no-hardlinks", REPO_ROOT, repoDir]);
  await runGit(repoDir, ["checkout", "-B", "demo-main"]);
  await prepareCatalogPrBranch(repoDir);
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
