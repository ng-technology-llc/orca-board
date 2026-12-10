import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  commitTestFile,
  createIsolatedToolBin,
  runRealGit,
  spawnCommand,
  writeExecutableScript,
} from "../../testing/fixtures/guard-runner.ts";
import {
  CLEAN_TEXTS,
  PASS_ENV,
  QUOTE,
  conversationPathLeaks,
  plantOwnerQuoteHome,
  readPassCode,
  type OwnerQuoteHome,
} from "../owner-quote/owner-quote-shim-test-fixture.ts";
import { OUTBOUND_GH_SCRIPT, createOutboundGhFixture, type OutboundGhFixture } from "./outbound-gh-test-fixture.ts";

let fx: OutboundGhFixture;
let home: OwnerQuoteHome;
let shimBin: string;
let realGhPath: string;
let realGitPath: string;
let recordFile: string;
const restoreModes: Array<{ readonly path: string; readonly mode: number }> = [];

beforeEach(async () => {
  fx = await createOutboundGhFixture();
  home = plantOwnerQuoteHome({ tempDir: fx.tempDir, homeDir: fx.fakeHomeDir });
  const tools = await createIsolatedToolBin({
    dir: join(fx.tempDir, "git-tool-bin"),
    hostEnv: process.env,
    includeGit: true,
  });
  if (tools.realGitPath === null) throw new Error("缺少真 git");
  realGitPath = tools.realGitPath;

  const shimDir = join(fx.tempDir, "shim-bin");
  const realDir = join(fx.tempDir, "real-bin");
  recordFile = join(fx.tempDir, "real-gh.log");
  mkdirSync(shimDir, { recursive: true });
  mkdirSync(realDir, { recursive: true });
  writeFileSync(recordFile, "", "utf8");
  shimBin = join(shimDir, "gh");
  await writeExecutableScript(
    shimBin,
    `#!/usr/bin/env bash\nexec env ORCA_BOARD_GH_SHIM="$0" "${process.execPath}" "${OUTBOUND_GH_SCRIPT}" "$@"\n`,
  );
  realGhPath = join(realDir, "gh");
  await writeExecutableScript(
    realGhPath,
    `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> "${recordFile}"\nexit 0\n`,
  );
});

afterEach(async () => {
  while (restoreModes.length > 0) {
    const item = restoreModes.pop();
    if (item !== undefined) chmodSync(item.path, item.mode);
  }
  await fx.cleanup();
});

function runShim(params: {
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly extraEnv?: Readonly<Record<string, string | undefined>>;
  readonly stdinText?: string;
}) {
  return spawnCommand({
    bin: shimBin,
    args: params.args,
    cwd: params.cwd ?? fx.tempDir,
    ...(params.stdinText !== undefined ? { stdin: params.stdinText } : {}),
    env: {
      PATH: [join(fx.tempDir, "shim-bin"), join(fx.tempDir, "real-bin"), fx.toolBinDir].join(":"),
      ...home.env,
      ORCA_BOARD_REAL_GH: realGhPath,
      ORCA_BOARD_REAL_GIT: realGitPath,
      ORCA_BOARD_GITLEAKS_BIN: fx.gitleaksPath,
      ORCA_BOARD_PRIVATE_GITLEAKS: fx.fakePrivateConfigPath,
      ...params.extraEnv,
    },
  });
}

it("审查 #3：换了 GH_REPO、GH_HOST、-R 或无编号 gh pr comment 切换分支后，旧放行码均失效", async () => {
  const args = ["issue", "comment", "7", "--body", `按要求：${QUOTE.ghBody}`];
  const first = await runShim({ args, extraEnv: { GH_REPO: "org-a/repo-1" } });
  expect(first.code).toBe(1);
  const code = readPassCode(first.stderr);

  // 换 GH_REPO 照样拦
  const changedRepo = await runShim({
    args,
    extraEnv: { GH_REPO: "org-b/repo-2", [PASS_ENV]: code },
  });
  expect(changedRepo.code, "换了 GH_REPO 后旧放行码不应通过").toBe(1);

  // 换 GH_HOST 照样拦
  const changedHost = await runShim({
    args,
    extraEnv: { GH_REPO: "org-a/repo-1", GH_HOST: "ghe.example.invalid", [PASS_ENV]: code },
  });
  expect(changedHost.code, "换了 GH_HOST 后旧放行码不应通过").toBe(1);

  // 换 -R 照样拦
  const changedFlagRepo = await runShim({
    args: ["-R", "org-b/repo-2", ...args],
    extraEnv: { [PASS_ENV]: code },
  });
  expect(changedFlagRepo.code).toBe(1);

  // 在本地仓库中，不带 PR 编号的 gh pr comment 切换分支后旧码应失效
  const repoDir = join(fx.tempDir, "pr-branch-repo");
  mkdirSync(repoDir);
  const gitEnv = { HOME: fx.fakeHomeDir, PATH: fx.toolBinDir, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  await runRealGit(realGitPath, repoDir, ["init", "-q", "-b", "feat-one"], gitEnv);
  await commitTestFile({ realGitPath, repoDir, env: gitEnv, fileName: "a.txt", content: "a\n", message: "init" });

  const prArgs = ["pr", "comment", "--body", `同步：${QUOTE.ghBody}`];
  const firstPr = await runShim({ args: prArgs, cwd: repoDir });
  expect(firstPr.code).toBe(1);
  const prCode = readPassCode(firstPr.stderr);

  // 切到另一个分支后，同名命令用旧码必须拦下
  await runRealGit(realGitPath, repoDir, ["checkout", "-q", "-b", "feat-two"], gitEnv);
  const switchedBranch = await runShim({ args: prArgs, cwd: repoDir, extraEnv: { [PASS_ENV]: prCode } });
  expect(switchedBranch.code, "切换分支后无编号 gh pr comment 旧放行码不应通过").toBe(1);
  expect(readFileSync(recordFile, "utf8")).toBe("");
});

it("审查 #4：对话文件或目录不可读时 gh 替身拦下并报不含路径的错；根目录不存在照常放行", async () => {
  const args = ["issue", "comment", "8", "--body", CLEAN_TEXTS[0]];
  const [claudeFile = ""] = home.conversationFiles;
  chmodSync(claudeFile, 0o000);
  restoreModes.push({ path: claudeFile, mode: 0o644 });

  const fileBlocked = await runShim({ args });
  expect(fileBlocked.code).toBe(1);
  expect(fileBlocked.stderr).toContain("不能查就不发");
  expect(conversationPathLeaks(home, fileBlocked.stderr)).toEqual([]);

  chmodSync(claudeFile, 0o644);
  const projDir = dirname(claudeFile);
  chmodSync(projDir, 0o000);
  restoreModes.push({ path: projDir, mode: 0o755 });
  const dirBlocked = await runShim({ args });
  expect(dirBlocked.code).toBe(1);
  expect(dirBlocked.stderr).toContain("不能查就不发");
  expect(conversationPathLeaks(home, dirBlocked.stderr)).toEqual([]);
  expect(readFileSync(recordFile, "utf8")).toBe("");

  chmodSync(projDir, 0o755);
  const emptyHome = join(fx.tempDir, "empty-home");
  mkdirSync(emptyHome, { recursive: true });
  const cleanOk = await runShim({
    args,
    extraEnv: {
      HOME: emptyHome,
      XDG_DATA_HOME: join(fx.tempDir, "missing-data"),
      XDG_CACHE_HOME: join(fx.tempDir, "empty-cache"),
    },
  });
  expect(cleanOk.code, cleanOk.stderr).toBe(0);
});

it("审查 #5：gh --fill 提交说明与标准输入 (-) 夹带原话均被拦下", async () => {
  // 标准输入 -
  const stdinBlocked = await runShim({
    args: ["pr", "comment", "9", "--body-file", "-"],
    stdinText: `标准输入正文：${QUOTE.ghFile}\n`,
  });
  expect(stdinBlocked.code).toBe(1);

  // --fill 从本地提交说明带出原话
  const repoDir = join(fx.tempDir, "fill-repo");
  mkdirSync(repoDir);
  const gitEnv = { HOME: fx.fakeHomeDir, PATH: fx.toolBinDir, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  await runRealGit(realGitPath, repoDir, ["init", "-q", "-b", "main"], gitEnv);
  await commitTestFile({ realGitPath, repoDir, env: gitEnv, fileName: "base.txt", content: "base\n", message: "base" });
  await runRealGit(realGitPath, repoDir, ["checkout", "-q", "-b", "feat"], gitEnv);
  await commitTestFile({
    realGitPath,
    repoDir,
    env: gitEnv,
    fileName: "feat.txt",
    content: "clean\n",
    message: `功能改动\n\n${QUOTE.commitMsg}`,
  });

  const fillBlocked = await runShim({ args: ["pr", "create", "--fill"], cwd: repoDir });
  expect(fillBlocked.code).toBe(1);
  expect(readFileSync(recordFile, "utf8")).toBe("");
});
