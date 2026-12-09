import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { extractGitRangeContent, scanVirtualFiles } from "../index.ts";
import {
  FAKE_PRIV_ASCII,
  buildFakeGitHubToken,
  createLeakScanTestFixture,
  findLeakedPlaintext,
  runTestGit,
  type LeakScanTestFixture,
} from "../testing/leak-scan.e2e-helper.ts";

let fx: LeakScanTestFixture;

beforeEach(async () => {
  fx = await createLeakScanTestFixture(["内部", "测试", "代号甲"].join(""));
});

afterEach(async () => {
  await fx.cleanup();
});

it("extractGitRangeContent 支持自定义仓库 .gitleaks.toml 与 annotated tag 扫描", async () => {
  const { repoDir, baseSha } = await fx.initRepoWithBase();
  const customMarker = ["CUSTOM", "SECRET", "XYZ987654"].join("_");
  const headSha = await fx.commitFile(repoDir, "app.txt", `val=${customMarker}\n`, "custom rule commit");

  expect(
    (await runTestGit(repoDir, ["tag", "-a", "v1.0.0", "-m", `release ${FAKE_PRIV_ASCII}`])).code,
  ).toBe(0);
  const tagSha = (await runTestGit(repoDir, ["rev-parse", "v1.0.0"])).stdout.trim();

  const customGitleaksToml = join(fx.tempDir, "repo-gitleaks.toml");
  await writeFile(
    customGitleaksToml,
    [
      "[extend]",
      "useDefault = true",
      "",
      "[[rules]]",
      'id = "custom-repo-rule"',
      `regex = '''${customMarker}'''`,
      "",
    ].join("\n"),
    "utf8",
  );

  const rangeRes = await extractGitRangeContent({
    gitBin: "git",
    cwd: repoDir,
    env: { PATH: process.env["PATH"] },
    revArgs: [`${baseSha}..${headSha}`],
    tags: [{ refName: "refs/tags/v1.0.0", sha: tagSha }],
  });
  expect(rangeRes.ok).toBe(true);
  if (!rangeRes.ok) return;
  expect(rangeRes.tags).toHaveLength(1);

  const scanRes = await scanVirtualFiles({
    files: rangeRes.virtualFiles,
    env: { PATH: process.env["PATH"] },
    gitleaksBin: "gitleaks",
    defaultConfigPath: customGitleaksToml,
    privateConfigPath: fx.privateConfigPath,
  });
  expect(scanRes.kind).toBe("leaks");
  if (scanRes.kind !== "leaks") return;
  expect(scanRes.findings.some((f) => f.ruleId === "custom-repo-rule")).toBe(true);
  expect(scanRes.findings.some((f) => f.category === "private_word")).toBe(true);
  expect(findLeakedPlaintext(scanRes, [customMarker, FAKE_PRIV_ASCII])).toBeNull();
});

it("extractGitRangeContent 在读入 blob 前强制执行单文件、总字节与提交数硬上限", async () => {
  const { repoDir, baseSha } = await fx.initRepoWithBase();
  const headSha = await fx.commitFile(repoDir, "big.txt", "a".repeat(256), "commit big file");

  const fileLimitRes = await extractGitRangeContent({
    gitBin: "git",
    cwd: repoDir,
    env: { PATH: process.env["PATH"] },
    revArgs: [`${baseSha}..${headSha}`],
    limits: { maxFileBytes: 64 },
  });
  expect(fileLimitRes.ok).toBe(false);
  if (fileLimitRes.ok) return;
  expect(fileLimitRes.code).toBe("limit_exceeded");
  expect(fileLimitRes.limitKind).toBe("max_file_bytes");

  const totalLimitRes = await extractGitRangeContent({
    gitBin: "git",
    cwd: repoDir,
    env: { PATH: process.env["PATH"] },
    revArgs: [`${baseSha}..${headSha}`],
    limits: { maxTotalBytes: 100 },
  });
  expect(totalLimitRes.ok).toBe(false);
  if (totalLimitRes.ok) return;
  expect(totalLimitRes.limitKind).toBe("max_total_bytes");

  const commitLimitRes = await extractGitRangeContent({
    gitBin: "git",
    cwd: repoDir,
    env: { PATH: process.env["PATH"] },
    revArgs: [headSha],
    limits: { maxCommits: 1 },
  });
  expect(commitLimitRes.ok).toBe(false);
  if (commitLimitRes.ok) return;
  expect(commitLimitRes.limitKind).toBe("max_commits");
});

it("gitlink/submodule (160000) 重命名时旧路径含密钥也必拦且不泄露原文", async () => {
  const fakeToken = buildFakeGitHubToken();
  const { repoDir, baseSha } = await fx.initRepoWithBase();
  const oldSubPath = `sub-${fakeToken}`;
  expect(
    (await runTestGit(repoDir, ["update-index", "--add", "--cacheinfo", `160000,${baseSha},${oldSubPath}`])).code,
  ).toBe(0);
  expect((await runTestGit(repoDir, ["commit", "-m", "add gitlink"])).code).toBe(0);
  const addLinkSha = (await runTestGit(repoDir, ["rev-parse", "HEAD"])).stdout.trim();

  expect((await runTestGit(repoDir, ["rm", "--cached", oldSubPath])).code).toBe(0);
  expect(
    (await runTestGit(repoDir, ["update-index", "--add", "--cacheinfo", `160000,${baseSha},sub-clean`])).code,
  ).toBe(0);
  expect((await runTestGit(repoDir, ["commit", "-m", "rename gitlink"])).code).toBe(0);
  const renameLinkSha = (await runTestGit(repoDir, ["rev-parse", "HEAD"])).stdout.trim();

  const rangeRes = await extractGitRangeContent({
    gitBin: "git",
    cwd: repoDir,
    env: { PATH: process.env["PATH"] },
    revArgs: [`${addLinkSha}..${renameLinkSha}`],
  });
  expect(rangeRes.ok).toBe(true);
  if (!rangeRes.ok) return;
  const scanRes = await scanVirtualFiles({
    files: rangeRes.virtualFiles,
    env: { PATH: process.env["PATH"] },
    gitleaksBin: "gitleaks",
    privateConfigPath: fx.privateConfigPath,
  });
  expect(scanRes.kind).toBe("leaks");
  expect(findLeakedPlaintext(scanRes, [fakeToken])).toBeNull();
});
