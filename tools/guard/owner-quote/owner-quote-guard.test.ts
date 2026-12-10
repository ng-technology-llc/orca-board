import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { OwnerQuoteCacheError, createOwnerQuoteMatcher } from "@orca-board/leak-scan";
import {
  OWNER_QUOTE_PASS_ENV,
  buildGhOutboundPassScope,
  buildGitPushPassScope,
  issueOwnerQuotePass,
  verifyOwnerQuotePass,
} from "./owner-quote-pass.ts";
import {
  checkGhOutboundOwnerQuotes,
  findMatchedLineRanges,
  formatOwnerQuoteGuardFailure,
  formatSafeOwnerQuoteError,
} from "./owner-quote-guard.ts";
import { runOutboundLeakAndQuoteChecks } from "../outbound-github/gh-exec.ts";

let tempDir: string;

beforeEach(() => {
  tempDir = mkdtempSync(join(tmpdir(), "orca-owner-quote-guard-unit-"));
});

afterEach(() => {
  rmSync(tempDir, { recursive: true, force: true });
});

it("放行码使用本机 0600 盐做 HMAC 绑定：只认同一推送/外发、不含原话、换目标或内容立即失效", () => {
  const cacheDir = join(tempDir, "cache");
  const shaA = "a".repeat(40);
  const shaB = "b".repeat(40);
  const zero = "0".repeat(40);

  const gitScope = buildGitPushPassScope({
    remoteName: "origin",
    remoteUrl: "https://example.invalid/org/repo.git",
    updates: [{ localRef: "refs/heads/main", localSha: shaA, remoteRef: "refs/heads/main", remoteSha: zero }],
  });

  // 尚无盐文件时任何伪造放行码都应判无效，且不提前创建密钥文件
  expect(
    verifyOwnerQuotePass({ env: { [OWNER_QUOTE_PASS_ENV]: "AAAAAAAAAAAAAAAAAAAA" }, cacheDir, scope: gitScope }),
  ).toBe("invalid");

  const code = issueOwnerQuotePass({ cacheDir, scope: gitScope });
  expect(code).toMatch(/^[A-Za-z0-9_-]{32}$/u);
  expect(statSync(join(cacheDir, "pass-secret.key")).mode & 0o777).toBe(0o600);

  expect(verifyOwnerQuotePass({ env: {}, cacheDir, scope: gitScope })).toBe("missing");
  expect(verifyOwnerQuotePass({ env: { [OWNER_QUOTE_PASS_ENV]: code }, cacheDir, scope: gitScope })).toBe("valid");
  expect(verifyOwnerQuotePass({ env: { [OWNER_QUOTE_PASS_ENV]: `${code}x` }, cacheDir, scope: gitScope })).toBe("invalid");

  // 换提交 SHA 或换目标分支均失效
  const otherCommitScope = buildGitPushPassScope({
    remoteName: "origin",
    remoteUrl: "https://example.invalid/org/repo.git",
    updates: [{ localRef: "refs/heads/main", localSha: shaB, remoteRef: "refs/heads/main", remoteSha: zero }],
  });
  const otherBranchScope = buildGitPushPassScope({
    remoteName: "origin",
    remoteUrl: "https://example.invalid/org/repo.git",
    updates: [{ localRef: "refs/heads/main", localSha: shaA, remoteRef: "refs/heads/side", remoteSha: zero }],
  });
  expect(verifyOwnerQuotePass({ env: { [OWNER_QUOTE_PASS_ENV]: code }, cacheDir, scope: otherCommitScope })).toBe("invalid");
  expect(verifyOwnerQuotePass({ env: { [OWNER_QUOTE_PASS_ENV]: code }, cacheDir, scope: otherBranchScope })).toBe("invalid");

  // gh 放行码绑定命令、外发内容与工作目录，且绝不含原话
  const quote = "发布之前先把测试环境里的旧数据全部清掉，再用新的种子数据从头跑一遍完整的回归测试";
  const ghScope = buildGhOutboundPassScope({
    args: ["pr", "comment", "5", "--body-file", "note.md"],
    parts: [{ label: "引用文件 note.md", text: quote }],
    cwd: "/repo/a",
  });
  const ghCode = issueOwnerQuotePass({ cacheDir, scope: ghScope });
  expect(ghCode).not.toContain("发布");
  expect(verifyOwnerQuotePass({ env: { [OWNER_QUOTE_PASS_ENV]: ghCode }, cacheDir, scope: ghScope })).toBe("valid");

  const ghChangedText = buildGhOutboundPassScope({
    args: ["pr", "comment", "5", "--body-file", "note.md"],
    parts: [{ label: "引用文件 note.md", text: `${quote}（补充）` }],
    cwd: "/repo/a",
  });
  const ghOtherPr = buildGhOutboundPassScope({
    args: ["pr", "comment", "6", "--body-file", "note.md"],
    parts: [{ label: "引用文件 note.md", text: quote }],
    cwd: "/repo/a",
  });
  expect(verifyOwnerQuotePass({ env: { [OWNER_QUOTE_PASS_ENV]: ghCode }, cacheDir, scope: ghChangedText })).toBe("invalid");
  expect(verifyOwnerQuotePass({ env: { [OWNER_QUOTE_PASS_ENV]: ghCode }, cacheDir, scope: ghOtherPr })).toBe("invalid");
});

it("findMatchedLineRanges 精准定位单行与跨多行折行的原话，干净文件只查一次", () => {
  const quote = "设置页里的通知开关默认要关掉，用户自己打开以后才发邮件，不要一上来就给人发一堆提醒";
  const matcher = createOwnerQuoteMatcher();
  matcher.addOwnerMessage(quote);

  let cleanCalls = 0;
  const cleanRanges = findMatchedLineRanges(
    [
      { lineNumber: 1, text: "第一行干净文字" },
      { lineNumber: 2, text: "第二行干净文字" },
    ],
    (text) => {
      cleanCalls += 1;
      return matcher.inspect(text);
    },
  );
  expect(cleanRanges).toEqual([]);
  expect(cleanCalls).toBe(1);

  const singleHit = findMatchedLineRanges(
    [
      { lineNumber: 2, text: "普通说明" },
      { lineNumber: 4, text: `注意：${quote}。` },
      { lineNumber: 5, text: "收尾" },
    ],
    (text) => matcher.inspect(text),
  );
  expect(singleHit).toEqual([{ startLine: 4, endLine: 4 }]);

  // 拆成连续三行折行写入时应定位到连续行区间
  const wrappedHit = findMatchedLineRanges(
    [
      { lineNumber: 1, text: "标题" },
      { lineNumber: 10, text: "设置页里的通知开关默认要关掉，" },
      { lineNumber: 11, text: "用户自己打开以后才发邮件，" },
      { lineNumber: 12, text: "不要一上来就给人发一堆提醒" },
    ],
    (text) => matcher.inspect(text),
  );
  expect(wrappedHit).toEqual([{ startLine: 10, endLine: 12 }]);
});

it("缓存锁超时或缓存目录不可用时按 fail-closed 报错，且绝不泄露路径或原话", () => {
  const busyMsg = formatSafeOwnerQuoteError(new OwnerQuoteCacheError("cache_io_error", "SQLITE_BUSY"), "推");
  expect(busyMsg).toContain("等待锁超时");
  expect(busyMsg).toContain("SQLITE_BUSY");
  expect(busyMsg).toContain("不能查就不推");

  const dirMsg = formatSafeOwnerQuoteError(new OwnerQuoteCacheError("cache_dir_unavailable", "EACCES"), "发");
  expect(dirMsg).toContain("cache_dir_unavailable:EACCES");
  expect(dirMsg).toContain("不能查就不发");

  // 用普通文件占住 XDG_CACHE_HOME，验证真实检查返回 error（不放行、不打放行码、不泄路径）
  const blockedCacheFile = join(tempDir, "not-a-dir");
  writeFileSync(blockedCacheFile, "blocker", "utf8");
  const outcome = checkGhOutboundOwnerQuotes({
    args: ["issue", "comment", "1", "--body", "普通评论"],
    parts: [{ label: "--body", text: "普通评论" }],
    cwd: tempDir,
    env: { HOME: tempDir, XDG_CACHE_HOME: blockedCacheFile },
  });
  expect(outcome.kind).toBe("error");
  const formatted = formatOwnerQuoteGuardFailure({
    summary: "gh issue comment",
    actionVerb: "发",
    outcome,
  });
  expect(formatted).not.toBeNull();
  expect(formatted).toContain("不能查就不发");
  expect(formatted).not.toContain(blockedCacheFile);
  expect(formatted).not.toContain(OWNER_QUOTE_PASS_ENV);
});

it("先完成 gitleaks 扫描再进入同步的原话库检查，避免原话库等锁阻塞事件循环把 gitleaks 误报为超时", async () => {
  const events: string[] = [];
  let gitleaksFinishedBeforeQuoteCheck = false;
  const deny = await runOutboundLeakAndQuoteChecks({
    summary: "gh pr comment",
    args: ["pr", "comment", "1", "--body", "hello"],
    parts: [{ label: "--body", text: "hello" }],
    cwd: tempDir,
    env: { HOME: tempDir },
    privateConfigPath: join(tempDir, "priv.toml"),
    runGitleaksStdin: async ({ mode }) => {
      await Promise.resolve();
      events.push(`gitleaks:${mode}`);
      return { kind: "clean" };
    },
    checkOwnerQuotes: () => {
      gitleaksFinishedBeforeQuoteCheck =
        events.includes("gitleaks:default") && events.includes("gitleaks:private");
      events.push("owner-quote");
      return { kind: "error", message: "原话库正被其他进程占用、等待锁超时（SQLITE_BUSY），不能查就不发。" };
    },
  });
  expect(gitleaksFinishedBeforeQuoteCheck).toBe(true);
  expect(events).toEqual(["gitleaks:default", "gitleaks:private", "owner-quote"]);
  expect(deny).not.toBeNull();
  expect(deny).toContain("SQLITE_BUSY");
  expect(deny).not.toContain("gitleaks 扫描超时");
});
