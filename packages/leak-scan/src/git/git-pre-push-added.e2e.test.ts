import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  captureReadOnlyGitText,
  createOwnerQuoteMatcher,
  extractPrePushAddedTexts,
  inspectTextWithPostingLookup,
  resolveNonShimGitBinary,
  type PrePushAddedBlob,
  type PrePushAddedCommit,
  type PrePushUpdate,
} from "../index.ts";

const QUOTE_DIFF_ATTR =
  "每次发版之前必须把旧缓存目录全部清干净，然后再跑一遍完整的端到端检查确认没有残留";
const QUOTE_NUL =
  "日志导出功能不要自动上传任何原始对话文件，全部留在本地并且由用户自己决定要不要拷贝";
const QUOTE_UTF16 =
  "账单对账页面把已结清和未结清分成两个标签页显示，默认只展开最近三十天内的未结清记录";
const QUOTE_BLOB =
  "定时巡检任务只在工作日白天跑，周末和节假日一律静默跳过，不要在半夜给人发告警消息";
const QUOTE_TREE =
  "导入模板里遇到缺省字段不要悄悄补零，直接标红停下来让人确认以后再继续往数据库里写";
const QUOTE_TAG_MSG =
  "升级脚本在覆盖旧配置之前先自动留一份带时间戳的备份文件，失败时能一条命令直接退回去";
const QUOTE_MERGE =
  "合并冲突解决完以后把测试夹具里的临时账号全部删掉，不要把任何本地调试用的地址留进仓库";
const QUOTE_FORCE =
  "强推之前先把历史提交里夹带的内部排查记录彻底重写掉，只保留对外可见的干净改动和说明";
const ZERO_SHA = "0".repeat(40);

let tempDir: string;
let remoteRepo: string;
let localRepo: string;
let realGit: string;
let gitEnv: Readonly<Record<string, string | undefined>>;

function runFixtureGit(
  gitBin: string,
  cwd: string,
  args: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): string {
  return execFileSync(gitBin, args, { cwd, env, encoding: "utf8" }).trim();
}

function commitFixtureFile(
  gitBin: string,
  cwd: string,
  env: Readonly<Record<string, string | undefined>>,
  fileName: string,
  content: string,
  message: string,
): void {
  writeFileSync(join(cwd, fileName), content, "utf8");
  runFixtureGit(gitBin, cwd, ["add", fileName], env);
  runFixtureGit(gitBin, cwd, ["commit", "-q", "-m", message], env);
}

function gitLocal(args: readonly string[]): string {
  return runFixtureGit(realGit, localRepo, args, gitEnv);
}

function allExtractedTexts(result: {
  readonly commits: readonly PrePushAddedCommit[];
  readonly tags: readonly { readonly message: string }[];
  readonly blobs?: readonly PrePushAddedBlob[];
}): readonly string[] {
  const out: string[] = [];
  for (const commit of result.commits) {
    out.push(commit.message);
    for (const file of commit.files) {
      out.push(file.addedLines.map((l) => l.text).join("\n"));
    }
  }
  for (const tag of result.tags) out.push(tag.message);
  for (const blob of result.blobs ?? []) {
    out.push(blob.lines.map((l) => l.text).join("\n"));
  }
  return out;
}

function matcherMatchesAny(quote: string, texts: readonly string[]): boolean {
  const matcher = createOwnerQuoteMatcher();
  matcher.addOwnerMessage(quote);
  return texts.some((t) => matcher.inspect(t).matched);
}

function createGitObject(type: "blob", content: Buffer): string {
  const filePath = join(tempDir, `obj-${String(Math.random())}.bin`);
  writeFileSync(filePath, content);
  return gitLocal(["hash-object", "-w", "-t", type, filePath]);
}

beforeEach(() => {
  realGit = resolveNonShimGitBinary("git", process.env);
  tempDir = mkdtempSync(join(tmpdir(), "orca-pre-push-added-e2e-"));
  const homeDir = join(tempDir, "home");
  mkdirSync(homeDir, { recursive: true });
  gitEnv = {
    HOME: homeDir,
    PATH: process.env["PATH"],
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "Test",
    GIT_AUTHOR_EMAIL: "test@example.invalid",
    GIT_COMMITTER_NAME: "Test",
    GIT_COMMITTER_EMAIL: "test@example.invalid",
  };
  remoteRepo = join(tempDir, "remote.git");
  localRepo = join(tempDir, "local");
  mkdirSync(remoteRepo);
  mkdirSync(localRepo);
  runFixtureGit(realGit, remoteRepo, ["init", "--bare", "-q", "-b", "main"], gitEnv);
  runFixtureGit(realGit, localRepo, ["init", "-q", "-b", "main"], gitEnv);
  gitLocal(["remote", "add", "origin", remoteRepo]);
  commitFixtureFile(realGit, localRepo, gitEnv, "README.md", "初始干净说明\n", "init");
  gitLocal(["push", "-q", "-u", "origin", "main"]);
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

it("提取 .gitattributes -diff、含 NUL 字节与 UTF-16 文件中的内容（不漏查二进制类文件）", async () => {
  const remoteBefore = gitLocal(["rev-parse", "HEAD"]);
  writeFileSync(join(localRepo, ".gitattributes"), "*.nodiff -diff\n", "utf8");
  writeFileSync(join(localRepo, "notes.nodiff"), `说明：${QUOTE_DIFF_ATTR}\n`, "utf8");
  writeFileSync(
    join(localRepo, "payload.bin"),
    Buffer.concat([Buffer.from([0x00, 0x01, 0x02]), Buffer.from(`正文：${QUOTE_NUL}\n`, "utf8")]),
  );
  const utf16Bom = Buffer.concat([
    Buffer.from([0xff, 0xfe]),
    Buffer.from(`记录：${QUOTE_UTF16}\n`, "utf16le"),
  ]);
  writeFileSync(join(localRepo, "report-utf16.txt"), utf16Bom);
  gitLocal(["add", ".gitattributes", "notes.nodiff", "payload.bin", "report-utf16.txt"]);
  gitLocal(["commit", "-q", "-m", "add binary-like files"]);
  const head = gitLocal(["rev-parse", "HEAD"]);

  const res = await extractPrePushAddedTexts({
    updates: [{ localRef: "refs/heads/main", localSha: head, remoteRef: "refs/heads/main", remoteSha: remoteBefore }],
    remoteName: "origin",
    remoteUrl: remoteRepo,
    gitBin: realGit,
    cwd: localRepo,
    env: gitEnv,
  });
  expect(res.ok).toBe(true);
  if (!res.ok) return;

  const texts = allExtractedTexts(res);
  expect(matcherMatchesAny(QUOTE_DIFF_ATTR, texts)).toBe(true);
  expect(matcherMatchesAny(QUOTE_NUL, texts)).toBe(true);
  expect(matcherMatchesAny(QUOTE_UTF16, texts)).toBe(true);
});

it("提取指向 blob 与 tree 的标签以及附注标签说明", async () => {
  const blobSha = createGitObject("blob", Buffer.from(`裸对象：${QUOTE_BLOB}\n`, "utf8"));
  gitLocal(["tag", "-a", "blob-tag", "-m", `标签说明：${QUOTE_TAG_MSG}`, blobSha]);
  const blobTagSha = gitLocal(["rev-parse", "refs/tags/blob-tag"]);

  commitFixtureFile(realGit, localRepo, gitEnv, "tree-only.md", `树文件：${QUOTE_TREE}\n`, "tree commit");
  const treeSha = gitLocal(["rev-parse", "HEAD^{tree}"]);
  gitLocal(["tag", "tree-tag", treeSha]);

  const updates: readonly PrePushUpdate[] = [
    { localRef: "refs/tags/blob-tag", localSha: blobTagSha, remoteRef: "refs/tags/blob-tag", remoteSha: ZERO_SHA },
    { localRef: "refs/tags/tree-tag", localSha: treeSha, remoteRef: "refs/tags/tree-tag", remoteSha: ZERO_SHA },
  ];
  const res = await extractPrePushAddedTexts({
    updates,
    remoteName: "origin",
    remoteUrl: remoteRepo,
    gitBin: realGit,
    cwd: localRepo,
    env: gitEnv,
  });
  expect(res.ok).toBe(true);
  if (!res.ok) return;

  const texts = allExtractedTexts(res);
  expect(matcherMatchesAny(QUOTE_TAG_MSG, texts)).toBe(true);
  expect(matcherMatchesAny(QUOTE_BLOB, texts)).toBe(true);
  expect(matcherMatchesAny(QUOTE_TREE, texts)).toBe(true);
});

it("覆盖合并提交、多分支去重推送与强推重写历史", async () => {
  const baseSha = gitLocal(["rev-parse", "HEAD"]);
  commitFixtureFile(realGit, localRepo, gitEnv, "shared.md", "公共基线内容\n", "base shared");
  gitLocal(["push", "-q", "origin", "main"]);
  const pushedBase = gitLocal(["rev-parse", "HEAD"]);

  // 造一个合并提交，并在合并时手动引入一段新增文字
  gitLocal(["checkout", "-q", "-b", "feat-a"]);
  commitFixtureFile(realGit, localRepo, gitEnv, "a.md", "分支 A 干净内容\n", "feat a");
  const featASha = gitLocal(["rev-parse", "HEAD"]);

  gitLocal(["checkout", "-q", "main"]);
  commitFixtureFile(realGit, localRepo, gitEnv, "b.md", "主干干净内容\n", "main b");
  gitLocal(["merge", "-q", "--no-commit", "--no-ff", "feat-a"]);
  writeFileSync(join(localRepo, "merge-note.md"), `合并说明：${QUOTE_MERGE}\n`, "utf8");
  gitLocal(["add", "merge-note.md"]);
  gitLocal(["commit", "-q", "-m", "merge feat-a"]);
  const mergeSha = gitLocal(["rev-parse", "HEAD"]);

  // 多分支同时推送（main 和 feat-a 共享 featASha，不应重复提取）
  const multiRes = await extractPrePushAddedTexts({
    updates: [
      { localRef: "refs/heads/main", localSha: mergeSha, remoteRef: "refs/heads/main", remoteSha: pushedBase },
      { localRef: "refs/heads/feat-a", localSha: featASha, remoteRef: "refs/heads/feat-a", remoteSha: ZERO_SHA },
    ],
    remoteName: "origin",
    remoteUrl: remoteRepo,
    gitBin: realGit,
    cwd: localRepo,
    env: gitEnv,
  });
  expect(multiRes.ok).toBe(true);
  if (!multiRes.ok) return;
  const uniqueShas = new Set(multiRes.commits.map((c) => c.sha));
  expect(uniqueShas.size).toBe(multiRes.commits.length);
  expect(matcherMatchesAny(QUOTE_MERGE, allExtractedTexts(multiRes))).toBe(true);

  // 强推：回退到 baseSha 并另起一条重写后的历史，远端旧提交是 pushedBase
  gitLocal(["checkout", "-q", "--detach", baseSha]);
  commitFixtureFile(realGit, localRepo, gitEnv, "rewritten.md", `重写：${QUOTE_FORCE}\n`, "force rewrite");
  const forcedSha = gitLocal(["rev-parse", "HEAD"]);
  const forceRes = await extractPrePushAddedTexts({
    updates: [
      { localRef: "refs/heads/main", localSha: forcedSha, remoteRef: "refs/heads/main", remoteSha: pushedBase },
    ],
    remoteName: "origin",
    remoteUrl: remoteRepo,
    gitBin: realGit,
    cwd: localRepo,
    env: gitEnv,
  });
  expect(forceRes.ok).toBe(true);
  if (!forceRes.ok) return;
  expect(matcherMatchesAny(QUOTE_FORCE, allExtractedTexts(forceRes))).toBe(true);

  // 顺便确认只读查询未被损坏
  const revCheck = await captureReadOnlyGitText(realGit, ["rev-parse", "HEAD"], localRepo, gitEnv);
  expect(revCheck.exitCode).toBe(0);
});

it("审查二轮 #1：随机二进制文件不产生海量假文本与比对开销，同时仍能抓出嵌在随机二进制中的 UTF-8 与 UTF-16 原话", async () => {
  const remoteBefore = gitLocal(["rev-parse", "HEAD"]);
  // 256KB 纯随机二进制（不含原话）
  writeFileSync(join(localRepo, "random.bin"), randomBytes(256 * 1024));
  gitLocal(["add", "random.bin"]);
  gitLocal(["commit", "-q", "-m", "add random bin"]);
  const headRandom = gitLocal(["rev-parse", "HEAD"]);

  const randomRes = await extractPrePushAddedTexts({
    updates: [{ localRef: "refs/heads/main", localSha: headRandom, remoteRef: "refs/heads/main", remoteSha: remoteBefore }],
    remoteName: "origin",
    remoteUrl: remoteRepo,
    gitBin: realGit,
    cwd: localRepo,
    env: gitEnv,
  });
  expect(randomRes.ok).toBe(true);
  if (!randomRes.ok) return;

  const extractedRandomChars = allExtractedTexts(randomRes).reduce((sum, t) => sum + t.length, 0);
  let lookupCalls = 0;
  for (const text of allExtractedTexts(randomRes)) {
    inspectTextWithPostingLookup({
      text,
      lookupPostings: () => {
        lookupCalls += 1;
        return undefined;
      },
    });
  }
  expect(extractedRandomChars, "随机二进制不应被整块解码成海量文本").toBeLessThan(512);
  expect(lookupCalls, "随机二进制不应触发大量 shingle 查询").toBeLessThan(100);

  // 256KB 随机二进制末尾夹带 UTF-8、奇偏移 UTF-16LE 与 UTF-16BE 原话，仍能全部抓出
  const utf16Be = Buffer.from(QUOTE_UTF16, "utf16le");
  utf16Be.swap16();
  const embedded = Buffer.concat([
    randomBytes(128 * 1024),
    Buffer.from([0x00]),
    Buffer.from(QUOTE_NUL, "utf8"),
    Buffer.from([0x00, 0x7f, 0x00]), // 奇对齐前缀
    Buffer.from(QUOTE_DIFF_ATTR, "utf16le"),
    Buffer.from([0x00, 0x00]),
    utf16Be,
  ]);
  writeFileSync(join(localRepo, "embedded.bin"), embedded);
  gitLocal(["add", "embedded.bin"]);
  gitLocal(["commit", "-q", "-m", "add embedded bin"]);
  const headEmbedded = gitLocal(["rev-parse", "HEAD"]);

  const embeddedRes = await extractPrePushAddedTexts({
    updates: [{ localRef: "refs/heads/main", localSha: headEmbedded, remoteRef: "refs/heads/main", remoteSha: headRandom }],
    remoteName: "origin",
    remoteUrl: remoteRepo,
    gitBin: realGit,
    cwd: localRepo,
    env: gitEnv,
  });
  expect(embeddedRes.ok).toBe(true);
  if (!embeddedRes.ok) return;

  const embeddedTexts = allExtractedTexts(embeddedRes);
  expect(matcherMatchesAny(QUOTE_NUL, embeddedTexts)).toBe(true);
  expect(matcherMatchesAny(QUOTE_DIFF_ATTR, embeddedTexts)).toBe(true);
  expect(matcherMatchesAny(QUOTE_UTF16, embeddedTexts)).toBe(true);
});
