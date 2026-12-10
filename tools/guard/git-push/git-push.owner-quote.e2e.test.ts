import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { runRealGit, spawnCommand } from "../../testing/fixtures/guard-runner.ts";
import {
  CLEAN_TEXTS,
  QUOTE,
  conversationPathLeaks,
  plantOwnerQuoteHome,
  type OwnerQuoteHome,
} from "../owner-quote/owner-quote-shim-test-fixture.ts";
import { createGitPushFixture, type GitPushFixture } from "./git-push-test-fixture.ts";

let fx: GitPushFixture;
let home: OwnerQuoteHome;
let env: Record<string, string | undefined>;
const restoreModes: Array<{ readonly path: string; readonly mode: number }> = [];

beforeEach(async () => {
  fx = await createGitPushFixture();
  const homeDir = fx.baseEnv["HOME"];
  if (homeDir === undefined) throw new Error("git 推送夹具没给 HOME");
  home = plantOwnerQuoteHome({ tempDir: fx.tempDir, homeDir });
  env = { ...fx.baseEnv, ...home.env };
});

afterEach(async () => {
  while (restoreModes.length > 0) {
    const item = restoreModes.pop();
    if (item !== undefined) chmodSync(item.path, item.mode);
  }
  await fx.cleanup();
});

function push(args: readonly string[] = ["push", "origin", "main"], extraEnv?: Readonly<Record<string, string | undefined>>) {
  return spawnCommand({
    bin: fx.shimGit,
    args,
    cwd: fx.localRepo,
    env: extraEnv === undefined ? env : { ...env, ...extraEnv },
  });
}

it("审查 #1：.gitattributes -diff、含 NUL 字节与 UTF-16 文件夹带原话均被 git 替身拦下", async () => {
  const remoteBefore = await fx.remoteRef();

  // .gitattributes -diff
  writeFileSync(join(fx.localRepo, ".gitattributes"), "*.nodiff -diff\n", "utf8");
  writeFileSync(join(fx.localRepo, "doc.nodiff"), `说明：${QUOTE.fileLine}\n`, "utf8");
  await fx.gitLocal(["add", ".gitattributes", "doc.nodiff"]);
  await fx.gitLocal(["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-q", "-m", "nodiff"]);
  const resNoDiff = await push();
  expect(resNoDiff.code, resNoDiff.stderr).not.toBe(0);
  expect(await fx.remoteRef()).toBe(remoteBefore);

  // 含 NUL 字节
  await fx.gitLocal(["reset", "-q", "--hard", remoteBefore]);
  writeFileSync(
    join(fx.localRepo, "nul.bin"),
    Buffer.concat([Buffer.from([0x00, 0x02]), Buffer.from(QUOTE.fileLine, "utf8")]),
  );
  await fx.gitLocal(["add", "nul.bin"]);
  await fx.gitLocal(["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-q", "-m", "nul"]);
  const resNul = await push();
  expect(resNul.code, resNul.stderr).not.toBe(0);
  expect(await fx.remoteRef()).toBe(remoteBefore);

  // UTF-16LE with BOM
  await fx.gitLocal(["reset", "-q", "--hard", remoteBefore]);
  writeFileSync(
    join(fx.localRepo, "u16.txt"),
    Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(QUOTE.fileLine, "utf16le")]),
  );
  await fx.gitLocal(["add", "u16.txt"]);
  await fx.gitLocal(["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-q", "-m", "u16"]);
  const resU16 = await push();
  expect(resU16.code, resU16.stderr).not.toBe(0);
  expect(await fx.remoteRef()).toBe(remoteBefore);
});

it("审查 #2：指向 blob 或 tree 的标签以及附注标签说明夹带原话均被 git 替身拦下", async () => {
  // 附注标签说明含原话
  await fx.gitLocal(["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "tag", "-a", "v-note", "-m", QUOTE.commitMsg]);
  const tagNoteRes = await push(["push", "origin", "refs/tags/v-note"]);
  expect(tagNoteRes.code, tagNoteRes.stderr).not.toBe(0);

  // 指向 blob 的标签含原话
  const rawBlobFile = join(fx.tempDir, "raw-blob.txt");
  writeFileSync(rawBlobFile, `裸内容：${QUOTE.fileLine}\n`, "utf8");
  const blobSha = await fx.gitLocal(["hash-object", "-w", rawBlobFile]);
  await fx.gitLocal(["tag", "v-blob", blobSha]);
  const blobTagRes = await push(["push", "origin", "refs/tags/v-blob"]);
  expect(blobTagRes.code, blobTagRes.stderr).not.toBe(0);

  // 指向 tree 的标签含原话
  const baseSha = await fx.remoteRef();
  await fx.commitFile("tree-doc.md", `${QUOTE.ghBody}\n`, "tree doc");
  const treeSha = await fx.gitLocal(["rev-parse", "HEAD^{tree}"]);
  await fx.gitLocal(["reset", "-q", "--hard", baseSha]);
  await fx.gitLocal(["tag", "v-tree", treeSha]);
  const treeTagRes = await push(["push", "origin", "refs/tags/v-tree"]);
  expect(treeTagRes.code, treeTagRes.stderr).not.toBe(0);
});

it("审查 #4：对话文件或目录不可读时 git 替身拦下并报不含路径的错；根目录不存在照常放行", async () => {
  const remoteBefore = await fx.remoteRef();
  await fx.commitFile("clean1.md", `${CLEAN_TEXTS[0]}\n`, "clean 1");

  // 对话文件不可读
  const [claudeFile = ""] = home.conversationFiles;
  chmodSync(claudeFile, 0o000);
  restoreModes.push({ path: claudeFile, mode: 0o644 });
  const fileBlocked = await push();
  expect(fileBlocked.code, fileBlocked.stderr).not.toBe(0);
  expect(await fx.remoteRef()).toBe(remoteBefore);
  expect(fileBlocked.stderr).toContain("不能查就不推");
  expect(conversationPathLeaks(home, fileBlocked.stderr)).toEqual([]);

  // 恢复文件权限，改为项目目录不可读
  chmodSync(claudeFile, 0o644);
  const claudeProjDir = dirname(claudeFile);
  chmodSync(claudeProjDir, 0o000);
  restoreModes.push({ path: claudeProjDir, mode: 0o755 });
  const dirBlocked = await push();
  expect(dirBlocked.code, dirBlocked.stderr).not.toBe(0);
  expect(await fx.remoteRef()).toBe(remoteBefore);
  expect(dirBlocked.stderr).toContain("不能查就不推");
  expect(conversationPathLeaks(home, dirBlocked.stderr)).toEqual([]);

  // 对话根目录不存在：照常放行
  chmodSync(claudeProjDir, 0o755);
  const emptyHome = join(fx.tempDir, "no-conv-home");
  const emptyData = join(fx.tempDir, "no-conv-data");
  const emptyCache = join(fx.tempDir, "no-conv-cache");
  mkdirSync(emptyHome, { recursive: true });
  const cleanOk = await push(["push", "origin", "main"], {
    HOME: emptyHome,
    XDG_DATA_HOME: emptyData,
    XDG_CACHE_HOME: emptyCache,
  });
  expect(cleanOk.code, cleanOk.stderr).toBe(0);
});

it("审查 #5：合并提交、多分支与强推夹带原话均被 git 替身拦下", async () => {
  const baseSha = await fx.remoteRef();

  // 合并提交
  await fx.gitLocal(["checkout", "-q", "-b", "branch-a"]);
  await fx.commitFile("a.md", `${CLEAN_TEXTS[0]}\n`, "clean a");
  await fx.gitLocal(["checkout", "-q", "main"]);
  await fx.commitFile("b.md", `${CLEAN_TEXTS[2]}\n`, "clean b");
  await fx.gitLocal(["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "merge", "-q", "--no-commit", "--no-ff", "branch-a"]);
  writeFileSync(join(fx.localRepo, "merged.md"), `${QUOTE.fileLine}\n`, "utf8");
  await fx.gitLocal(["add", "merged.md"]);
  await fx.gitLocal(["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-q", "-m", "merge"]);
  const mergeRes = await push();
  expect(mergeRes.code, mergeRes.stderr).not.toBe(0);
  expect(await fx.remoteRef()).toBe(baseSha);

  // 多分支：一条干净一条夹带原话
  await fx.gitLocal(["reset", "-q", "--hard", baseSha]);
  await fx.gitLocal(["checkout", "-q", "-b", "branch-quote"]);
  await fx.commitFile("q.md", `${QUOTE.ghFile}\n`, "quote branch");
  await fx.gitLocal(["checkout", "-q", "main"]);
  const multiRes = await push(["push", "origin", "branch-a", "branch-quote"]);
  expect(multiRes.code, multiRes.stderr).not.toBe(0);

  // 强推：先把干净提交推上去，再 reset 改写历史夹带原话强推
  await fx.commitFile("normal.md", `${CLEAN_TEXTS[0]}\n`, "normal");
  await runRealGit(fx.realGitPath, fx.localRepo, ["push", "-q", "origin", "main"], fx.baseEnv);
  const pushedBeforeForce = await fx.remoteRef();
  await fx.gitLocal(["reset", "-q", "--hard", baseSha]);
  await fx.commitFile("forced.md", `${QUOTE.commitMsg}\n`, "forced quote");
  const forceRes = await push(["push", "--force", "origin", "main"]);
  expect(forceRes.code, forceRes.stderr).not.toBe(0);
  expect(await fx.remoteRef()).toBe(pushedBeforeForce);
});
