import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { z } from "zod";
import { parseJson } from "@orca-board/contract";
import { installShims } from "./shim-installer.ts";
import {
  REPO_ROOT,
  createInstallerFixture,
  type InstallerFixture,
} from "./install-shims-test-fixture.ts";
import { spawnCommand } from "../../testing/fixtures/guard-runner.ts";
import {
  PASS_ENV,
  QUOTE,
  conversationPathLeaks,
  plantOwnerQuoteHome,
  readPassCode,
  type OwnerQuoteHome,
} from "../owner-quote/owner-quote-shim-test-fixture.ts";
import { listCacheFiles } from "../owner-quote/owner-quote-test-fixture.ts";

let fx: InstallerFixture;

beforeEach(async () => {
  fx = await createInstallerFixture();
});

afterEach(async () => {
  await fx.cleanup();
});

async function verifySnapshotPrebuild(
  ownerQuoteEntry: string,
  home: OwnerQuoteHome,
  baseEnv: Readonly<Record<string, string | undefined>>,
): Promise<void> {
  expect(existsSync(ownerQuoteEntry)).toBe(true);
  const prebuild = await spawnCommand({
    bin: process.execPath,
    args: [ownerQuoteEntry, "update"],
    cwd: fx.tempDir,
    env: baseEnv,
  });
  expect(prebuild.code, prebuild.stderr).toBe(0);
  const prebuildJson = parseJson(
    prebuild.stdout.trim(),
    z.object({ files: z.number(), bytesRead: z.number() }),
  );
  expect(prebuildJson.files).toBe(2);
  expect(listCacheFiles(home.xdgCacheHome).length).toBeGreaterThan(0);
}

async function verifySnapshotGitShim(
  gitShimPath: string,
  home: OwnerQuoteHome,
  baseEnv: Readonly<Record<string, string | undefined>>,
): Promise<void> {
  const remoteBefore = await fx.readRemoteMain();
  const sha = await fx.commitLocal("snapshot-quote.md", `${QUOTE.fileLine}\n`, "快照原话测试");
  const blocked = await spawnCommand({
    bin: gitShimPath,
    args: ["push", "origin", "main"],
    cwd: fx.localRepo,
    env: baseEnv,
  });
  expect(blocked.code).not.toBe(0);
  expect(await fx.readRemoteMain()).toBe(remoteBefore);
  expect(conversationPathLeaks(home, blocked.stderr)).toEqual([]);

  const passed = await spawnCommand({
    bin: gitShimPath,
    args: ["push", "origin", "main"],
    cwd: fx.localRepo,
    env: { ...baseEnv, [PASS_ENV]: readPassCode(blocked.stderr) },
  });
  expect(passed.code, passed.stderr).toBe(0);
  expect(await fx.readRemoteMain()).toBe(sha);
}

async function verifySnapshotGhShim(
  ghShimPath: string,
  home: OwnerQuoteHome,
  baseEnv: Readonly<Record<string, string | undefined>>,
): Promise<void> {
  const ghArgs = ["issue", "comment", "321", "--body", `按要求：${QUOTE.ghBody}。`];
  const blocked = await spawnCommand({
    bin: ghShimPath,
    args: ghArgs,
    cwd: fx.tempDir,
    env: baseEnv,
  });
  expect(blocked.code).toBe(1);
  expect(conversationPathLeaks(home, blocked.stderr)).toEqual([]);

  const passed = await spawnCommand({
    bin: ghShimPath,
    args: ghArgs,
    cwd: fx.tempDir,
    env: { ...baseEnv, [PASS_ENV]: readPassCode(blocked.stderr) },
  });
  expect(passed.code, passed.stderr).toBe(0);
  expect(passed.stdout.trim()).toBe("REAL_GH_OK");
}

it("已安装快照支持脱离仓库预建原话库，且装好的 git/gh 替身都能查原话并用放行码放行（#321）", async () => {
  const installed = await installShims({
    sourceRoot: REPO_ROOT,
    binDir: fx.binDir,
    installDir: fx.installDir,
    realGit: fx.realGitPath,
    realGh: fx.realGhPath,
    nodeBin: process.execPath,
    gitleaksBin: fx.gitleaksPath,
    privateConfig: fx.privateConfigPath,
    bashBin: fx.bashPath,
  });

  const home = plantOwnerQuoteHome({
    tempDir: fx.tempDir,
    homeDir: join(fx.tempDir, "snapshot-home"),
  });
  const baseEnv: Record<string, string | undefined> = {
    PATH: fx.binDir,
    ...home.env,
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
  };

  const ownerQuoteEntry = join(installed.currentLinkPath, "owner-quote.mjs");
  expect(existsSync(ownerQuoteEntry)).toBe(true);
  await verifySnapshotPrebuild(ownerQuoteEntry, home, baseEnv);
  await verifySnapshotGitShim(installed.gitShimPath, home, baseEnv);
  await verifySnapshotGhShim(installed.ghShimPath, home, baseEnv);
});
