// #321（307-4）验收预写：git 替身推送前加查交办人原话，误拦给一次性放行码。
//
// 只测外面看得到的：经替身 `git push` 的退出码、远端裸仓库有没有被更新、报错里点出的提交/文件/行、放行码。
// 替身照 #320 的默认规则自己找对话：测试把 HOME、XDG_DATA_HOME、XDG_CACHE_HOME 都指到临时目录，
// 夹具对话摆在这些默认位置下（摆法见 tools/guard/owner-quote/owner-quote-shim-test-fixture.ts），不传任何额外参数。
//
// 工人要照着提供的：
//   - 因原话拦下时，输出里打印一处 `ORCA_BOARD_OWNER_QUOTE_PASS=<放行码>`（等号后可加引号；码只含字母、数字、`-`、`_`），
//     同时查到密钥或私人词时也照样打印；
//   - 带着放行码再推 = 同一条 `git push` 命令、环境变量 ORCA_BOARD_OWNER_QUOTE_PASS 设成那个码。
//
// 第 7 条（真实耗时）由负责人量，第 8 条（文档）、第 9 条（check 和 CI）判单时看，不写成测试；
// 第 6 条另需现有替身测试照过（判单时跑），这里补测「开着原话检查时密钥、私人词照拦」。
// 夹具里的原话、假密钥、私人词都是编的，不读本机真实对话和缓存。
import { existsSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { buildFakeGitHubToken, runRealGit, spawnCommand } from "../../testing/fixtures/guard-runner.ts";
import {
  CLEAN_TEXTS,
  DECOY_QUOTE,
  EXPECTED_SELF_CHECK,
  PASS_ENV,
  QUOTE,
  conversationPathLeaks,
  plantOwnerQuoteHome,
  readPassCode,
  selfCheckFixture,
  type OwnerQuoteHome,
} from "../owner-quote/owner-quote-shim-test-fixture.ts";
import { listCacheFiles } from "../owner-quote/owner-quote-test-fixture.ts";
import { createGitPushFixture, type GitPushFixture } from "./git-push-test-fixture.ts";

let fx: GitPushFixture;
let home: OwnerQuoteHome;
let env: Record<string, string | undefined>;

beforeEach(async () => {
  fx = await createGitPushFixture();
  const homeDir = fx.baseEnv["HOME"];
  if (homeDir === undefined) throw new Error("git 推送夹具没给 HOME");
  home = plantOwnerQuoteHome({ tempDir: fx.tempDir, homeDir });
  env = { ...fx.baseEnv, ...home.env };
});

afterEach(async () => {
  await fx.cleanup();
});

type PushResult = Awaited<ReturnType<typeof spawnCommand>>;

function push(args: readonly string[] = ["push", "origin", "main"], passCode?: string): Promise<PushResult> {
  return spawnCommand({
    bin: fx.shimGit,
    args,
    cwd: fx.localRepo,
    env: passCode === undefined ? env : { ...env, [PASS_ENV]: passCode },
  });
}

function output(res: PushResult): string {
  return `${res.stderr}\n${res.stdout}`;
}

async function remoteHas(ref: string): Promise<boolean> {
  const res = await spawnCommand({ bin: fx.realGitPath, args: ["rev-parse", "--verify", "-q", ref], cwd: fx.remoteRepo, env: fx.baseEnv });
  return res.code === 0;
}

function lineRef(fileName: string, line: number): RegExp {
  const escaped = fileName.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(`第\\s*${String(line)}\\s*行|${escaped}:${String(line)}(?!\\d)`, "u");
}

/** 一次推送外面看得到的结果：退出码是不是 0、远端 main 指到哪个提交。 */
async function outcome(res: PushResult): Promise<{ readonly exitedZero: boolean; readonly remoteMain: string }> {
  return { exitedZero: res.code === 0, remoteMain: await fx.remoteRef() };
}

/** 拦下：退出码非 0，远端 main 还在原处。 */
function blocked(remoteBefore: string): { readonly exitedZero: false; readonly remoteMain: string } {
  return { exitedZero: false, remoteMain: remoteBefore };
}

/** 推上去了：退出码 0，远端 main 更新到 sha。 */
function pushed(sha: string): { readonly exitedZero: true; readonly remoteMain: string } {
  return { exitedZero: true, remoteMain: sha };
}

function amendMessage(message: string): Promise<string> {
  return fx.gitLocal(["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "--amend", "-q", "-m", message]);
}

it("第 1 条：夹具自检——默认位置下的对话挑出 4 句原话、诱饵对话 2 句，参考比对判得对", () => {
  expect(selfCheckFixture(home)).toEqual(EXPECTED_SELF_CHECK);
});

it("第 1 条：提交说明夹带 Claude Code 对话里的原话，拦下、远端不变，报出是哪个提交，不打印对话文件路径", async () => {
  const remoteBefore = await fx.remoteRef();
  const sha = await fx.commitFile("release.md", `${CLEAN_TEXTS[0]}\n`, `整理发布脚本\n\n按要求：${QUOTE.commitMsg}。`);
  const res = await push();
  expect(await outcome(res), output(res)).toEqual(blocked(remoteBefore));
  expect(output(res), "应点出是哪个提交").toContain(sha.slice(0, 7));
  expect(conversationPathLeaks(home, output(res)), "不应打印对话文件路径").toEqual([]);
});

it("第 1 条：新增的一行夹带 agy 对话里的原话，拦下，报出那个提交、文件、行号，不点出同批的干净提交", async () => {
  const remoteBefore = await fx.remoteRef();
  const shaClean1 = await fx.commitFile("a.md", `${CLEAN_TEXTS[0]}\n`, "干净提交一");
  await fx.commitFile("settings.md", "# 设置页\n\n- 主题：跟随系统\n- 语言：简体中文\n", "设置页草稿");
  const shaQuote = await fx.commitFile(
    "settings.md",
    `# 设置页\n\n- 主题：跟随系统\n- 通知：${QUOTE.fileLine}。\n- 语言：简体中文\n`,
    "补通知开关",
  );
  const shaClean2 = await fx.commitFile("b.md", `${CLEAN_TEXTS[2]}\n`, "干净提交二");
  const res = await push();
  expect(await outcome(res), output(res)).toEqual(blocked(remoteBefore));
  const text = output(res);
  expect(text, "应点出夹带原话的提交").toContain(shaQuote.slice(0, 7));
  expect(text, "应点出文件").toContain("settings.md");
  expect(text, "应点出第 4 行").toMatch(lineRef("settings.md", 4));
  expect(text, "不应把干净提交当成出处").not.toContain(shaClean1.slice(0, 7));
  expect(text, "不应把干净提交当成出处").not.toContain(shaClean2.slice(0, 7));
  expect(conversationPathLeaks(home, text), "不应打印对话文件路径").toEqual([]);
});

it("第 1 条：不含原话的提交（只引 AI 回话、零星同字）照常推上去", async () => {
  await fx.commitFile("c.md", `${CLEAN_TEXTS[0]}\n`, CLEAN_TEXTS[1]);
  const sha = await fx.commitFile("d.md", `${CLEAN_TEXTS[2]}\n${CLEAN_TEXTS[1]}\n`, "补说明");
  const res = await push();
  expect(await outcome(res), output(res)).toEqual(pushed(sha));
});

it("第 1 条：只查新带出去的内容——文件里早已在远端的旧行含原话，这次只加了干净的一行，照常推上去", async () => {
  await fx.commitFile("history.md", `旧记录\n${QUOTE.fileLine}\n`, "旧记录");
  await runRealGit(fx.realGitPath, fx.localRepo, ["push", "-q", "origin", "main"], fx.baseEnv);
  const sha = await fx.commitFile("history.md", `旧记录\n${QUOTE.fileLine}\n${CLEAN_TEXTS[0]}\n`, "追加一行干净记录");
  const res = await push();
  expect(await outcome(res), output(res)).toEqual(pushed(sha));
});

it("第 3 条：被拦时打印放行码；同样的提交、同样的目标分支带着放行码再推一次能过", async () => {
  const remoteBefore = await fx.remoteRef();
  const sha = await fx.commitFile("notify.md", `${QUOTE.fileLine}\n`, "通知开关");
  const first = await push();
  expect(await outcome(first), output(first)).toEqual(blocked(remoteBefore));
  const code = readPassCode(output(first));
  const res = await push(["push", "origin", "main"], code);
  expect(await outcome(res), output(res)).toEqual(pushed(sha));
});

it("第 3 条：换一个提交（改了提交说明、原话还在），再用这个码照样拦", async () => {
  const remoteBefore = await fx.remoteRef();
  await fx.commitFile("notify.md", `${QUOTE.fileLine}\n`, "通知开关");
  const first = await push();
  expect(await outcome(first), output(first)).toEqual(blocked(remoteBefore));
  const code = readPassCode(output(first));
  await amendMessage("通知开关（改了说明）");
  const res = await push(["push", "origin", "main"], code);
  expect(await outcome(res), output(res)).toEqual(blocked(remoteBefore));
});

it("第 3 条：同样的提交推到别的目标分支，再用这个码照样拦", async () => {
  const remoteBefore = await fx.remoteRef();
  await fx.commitFile("notify.md", `${QUOTE.fileLine}\n`, "通知开关");
  const first = await push();
  expect(await outcome(first), output(first)).toEqual(blocked(remoteBefore));
  const code = readPassCode(output(first));
  const other = await push(["push", "origin", "HEAD:refs/heads/side"], code);
  expect(other.code, `换了目标分支应照样拦；输出：${output(other)}`).not.toBe(0);
  expect(await remoteHas("refs/heads/side"), "远端不应出现 side 分支").toBe(false);
});

it("第 4 条：一次推送同时夹带原话和假密钥，带着放行码照样被拦，报出密钥规则", async () => {
  const remoteBefore = await fx.remoteRef();
  await fx.commitFile("mixed.md", `${QUOTE.fileLine}\ntoken=${buildFakeGitHubToken()}\n`, "混合");
  const first = await push();
  expect(await outcome(first), output(first)).toEqual(blocked(remoteBefore));
  const again = await push(["push", "origin", "main"], readPassCode(output(first)));
  expect(await outcome(again), output(again)).toEqual(blocked(remoteBefore));
  expect(output(again)).toContain("github-pat");
});

it("第 4 条：一次推送同时夹带原话和私人词，带着放行码照样被拦，报出私人词规则", async () => {
  const remoteBefore = await fx.remoteRef();
  await fx.commitFile("mixed.md", `${QUOTE.fileLine}\n部署在 fake-host-alpha-88 上\n`, "混合");
  const first = await push();
  expect(await outcome(first), output(first)).toEqual(blocked(remoteBefore));
  const again = await push(["push", "origin", "main"], readPassCode(output(first)));
  expect(await outcome(again), output(again)).toEqual(blocked(remoteBefore));
  expect(output(again)).toContain("fake-private-host");
});

it("第 5 条：替身只读测试指定的临时目录——默认位置以外诱饵对话里的原话照常推上去，原话库缓存落在测试的 XDG_CACHE_HOME 下", async () => {
  const sha = await fx.commitFile("decoy.md", `${DECOY_QUOTE.outsideTree}\n${DECOY_QUOTE.ignoredXdgData}\n`, "诱饵");
  const res = await push();
  expect(await outcome(res), output(res)).toEqual(pushed(sha));
  expect(listCacheFiles(home.xdgCacheHome).length, "原话库缓存应建在测试的 XDG_CACHE_HOME 下").toBeGreaterThan(0);
  expect(existsSync(join(home.homeDir, ".cache", "orca-board")), "设了 XDG_CACHE_HOME 就不该往 $HOME/.cache 写").toBe(false);
});

it("第 6 条：开着原话检查（有夹具对话）时，不含原话的假密钥、私人词照拦", async () => {
  const remoteBefore = await fx.remoteRef();
  await fx.commitFile("secret.md", `token=${buildFakeGitHubToken()}\n`, "密钥");
  const secret = await push();
  expect(await outcome(secret), output(secret)).toEqual(blocked(remoteBefore));
  expect(output(secret)).toContain("github-pat");

  await fx.gitLocal(["reset", "-q", "--hard", remoteBefore]);
  await fx.commitFile("private.md", "部署在 fake-host-alpha-88 上\n", "私人词");
  const priv = await push();
  expect(await outcome(priv), output(priv)).toEqual(blocked(remoteBefore));
  expect(output(priv)).toContain("fake-private-host");
});
