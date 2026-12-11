// #474（#392 甲）验收预写：git 替身推送查原话时，先扣掉「推往的那个远端本地记下的 main（refs/remotes/<远端名>/main）
// 已跟踪文件里原样有的、够线的段落」，剩下的照现在的规则判。
//
// 只测外面看得到的：经替身 `git push` 的退出码、远端 bare 仓库的引用有没有变、报错里点出的提交/文件/行、输出和临时目录里写下的文件。
// 远端是本地 bare 仓库；带 Q 的公开文件用真 git 按远端名推过去，refs/remotes/origin/main 自然更新（不经替身）。
// 替身照默认位置自己找对话：HOME、XDG_DATA_HOME、XDG_CACHE_HOME、XDG_CONFIG_HOME 都指到临时目录（摆法见
// tools/guard/owner-quote/owner-quote-public-main-test-fixture.ts），不传任何额外参数。夹具里的原话、文件全是编的。
//
// 第 3 条前三种（只在本地没推的提交里、只在远端非 main 分支上、推到没有远端名的网址）先看照拦，再做一步对照：
// 把同样的公开文件放进远端 main（或改按远端名推），同一个提交就推得上去——证明拦下是因为这个条件，不是根本没扣。
// 第 3 条「N」、第 4 条、第 5 条是「照拦」类钉子，功能没做时也过。
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { spawnCommand } from "../../testing/fixtures/guard-runner.ts";
import {
  CLEAN_LINES,
  EXPECTED_PUBLIC_MAIN_SELF_CHECK,
  N,
  PUBLIC_FILE,
  Q,
  Q_THEN_N,
  Q_VARIANTS,
  commitFiles,
  git,
  leaksIn,
  leaksInFiles,
  plantConversations,
  publicFileText,
  selfCheckPublicMainFixture,
  snapshotFiles,
  writtenFilesSince,
  type GitTool,
  type PlantedConversations,
} from "../owner-quote/owner-quote-public-main-test-fixture.ts";
import { createGitPushFixture, type GitPushFixture } from "./git-push-test-fixture.ts";

let fx: GitPushFixture;
let planted: PlantedConversations;
let env: Record<string, string | undefined>;
let tool: GitTool;

beforeEach(async () => {
  fx = await createGitPushFixture();
  const homeDir = fx.baseEnv["HOME"];
  if (homeDir === undefined) throw new Error("git 推送夹具没给 HOME");
  planted = plantConversations({ tempDir: fx.tempDir, homeDir });
  env = { ...fx.baseEnv, ...planted.env };
  tool = { realGitPath: fx.realGitPath, env: fx.baseEnv };
});

afterEach(async () => {
  await fx.cleanup();
});

type PushResult = Awaited<ReturnType<typeof spawnCommand>>;

function push(args: readonly string[] = ["push", "origin", "main"]): Promise<PushResult> {
  return spawnCommand({ bin: fx.shimGit, args, cwd: fx.localRepo, env });
}

function output(res: PushResult): string {
  return `${res.stderr}\n${res.stdout}`;
}

/** 远端 bare 仓库里某个引用指到哪个提交；没有这个引用时是 null。 */
async function remoteRefOrNull(ref: string): Promise<string | null> {
  const res = await spawnCommand({ bin: fx.realGitPath, args: ["rev-parse", "--verify", "-q", ref], cwd: fx.remoteRepo, env: fx.baseEnv });
  return res.code === 0 ? res.stdout.trim() : null;
}

interface Outcome {
  readonly exitedZero: boolean;
  readonly remoteRef: string | null;
}

async function outcome(res: PushResult, ref = "refs/heads/main"): Promise<Outcome> {
  return { exitedZero: res.code === 0, remoteRef: await remoteRefOrNull(ref) };
}

/** 用真 git（不经替身）把带 Q 的公开文件提交到本地 main 并按远端名推上去：refs/remotes/origin/main 有了 Q。 */
async function publishQ(): Promise<string> {
  const sha = await commitFiles(tool, fx.localRepo, { [PUBLIC_FILE]: publicFileText() }, "公开笔记");
  await git(tool, fx.localRepo, ["push", "-q", "origin", "main"]);
  return sha;
}

function lineRef(fileName: string, line: number): RegExp {
  const escaped = fileName.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  return new RegExp(`第\\s*${String(line)}\\s*行|${escaped}:${String(line)}(?!\\d)`, "u");
}

it("第 1 条：夹具自检——对话里挑出 Q、N 两句，Q 的几种写法和 Q；N 现在都查得到，N 去掉短词组后查不到；推上去以后 origin/main 有 Q", async () => {
  expect(selfCheckPublicMainFixture(planted.conversationFile)).toEqual(EXPECTED_PUBLIC_MAIN_SELF_CHECK);
  const published = await publishQ();
  expect({
    trackingRef: await git(tool, fx.localRepo, ["rev-parse", "refs/remotes/origin/main"]),
    remoteMain: await fx.remoteRef(),
    hasQ: (await git(tool, fx.localRepo, ["show", `refs/remotes/origin/main:${PUBLIC_FILE}`])).includes(Q),
  }).toEqual({ trackingRef: published, remoteMain: published, hasQ: true });
});

it("第 1 条：Q 原样在 origin/main 的已跟踪文件里，推一个新提交、新增行和提交说明都带 Q——不拦，推上去", async () => {
  await publishQ();
  const sha = await commitFiles(tool, fx.localRepo, { "release-notes.md": `${CLEAN_LINES[0]}\n按要求：${Q}。\n` }, `整理发版记录\n\n按要求：${Q}。`);
  const res = await push();
  expect(await outcome(res), output(res)).toEqual({ exitedZero: true, remoteRef: sha });
});

it.each(Q_VARIANTS)("第 1 条：Q 在 origin/main 里，新增行里 Q 的写法是「$label」——不拦，推上去", async (variant) => {
  await publishQ();
  const sha = await commitFiles(tool, fx.localRepo, { "release-notes.md": `${CLEAN_LINES[0]}\n${variant.text}\n${CLEAN_LINES[1]}\n` }, "整理发版记录");
  const res = await push();
  expect(await outcome(res), output(res)).toEqual({ exitedZero: true, remoteRef: sha });
});

it("第 1 条：Q 在 origin/main 里，提交说明里 Q 加列表符、换了标点——不拦，推上去", async () => {
  await publishQ();
  const message = `整理发版记录\n\n${Q_VARIANTS.slice(1).map((v) => v.text).join("\n")}`;
  const sha = await commitFiles(tool, fx.localRepo, { "release-notes.md": `${CLEAN_LINES[0]}\n` }, message);
  const res = await push();
  expect(await outcome(res), output(res)).toEqual({ exitedZero: true, remoteRef: sha });
});

it("第 3 条：Q 只在本地没推的提交里（本地 main 有、origin/main 没有）——推别的分支带 Q 照拦；对照：把本地 main 推上去以后同一个分支能推", async () => {
  await commitFiles(tool, fx.localRepo, { [PUBLIC_FILE]: publicFileText() }, "公开笔记（还没推）");
  await git(tool, fx.localRepo, ["checkout", "-q", "-b", "topic", "refs/remotes/origin/main"]);
  const sha = await commitFiles(tool, fx.localRepo, { "release-notes.md": `按要求：${Q}。\n` }, "发版记录");
  const first = await push(["push", "origin", "topic"]);
  const firstOutcome = await outcome(first, "refs/heads/topic");

  await git(tool, fx.localRepo, ["push", "-q", "origin", "main"]);
  const second = await push(["push", "origin", "topic"]);
  expect(
    { onlyLocal: firstOutcome, afterMainPublished: await outcome(second, "refs/heads/topic") },
    `${output(first)}\n----\n${output(second)}`,
  ).toEqual({ onlyLocal: { exitedZero: false, remoteRef: null }, afterMainPublished: { exitedZero: true, remoteRef: sha } });
});

it("第 3 条：Q 只在远端的非 main 分支上（refs/remotes/origin/docs-draft 有、origin/main 没有）——推 main 带 Q 照拦；对照：那个提交进了远端 main 以后能推", async () => {
  const before = await fx.remoteRef();
  await git(tool, fx.localRepo, ["checkout", "-q", "-b", "docs-draft"]);
  await commitFiles(tool, fx.localRepo, { [PUBLIC_FILE]: publicFileText() }, "公开笔记草稿");
  await git(tool, fx.localRepo, ["push", "-q", "origin", "docs-draft"]);
  await git(tool, fx.localRepo, ["checkout", "-q", "main"]);
  await git(tool, fx.localRepo, ["merge", "-q", "--ff-only", "docs-draft"]);
  const sha = await commitFiles(tool, fx.localRepo, { "release-notes.md": `按要求：${Q}。\n` }, "发版记录");
  const first = await push();
  const firstOutcome = await outcome(first);

  await git(tool, fx.localRepo, ["push", "-q", "origin", "docs-draft:main"]);
  const second = await push();
  expect(
    { onlyOnOtherBranch: firstOutcome, afterInMain: await outcome(second) },
    `${output(first)}\n----\n${output(second)}`,
  ).toEqual({ onlyOnOtherBranch: { exitedZero: false, remoteRef: before }, afterInMain: { exitedZero: true, remoteRef: sha } });
});

it("第 3 条：推到没有远端名的网址（直接写远端仓库的位置，跟 origin 是同一个）带 Q 照拦；对照：同一个提交按远端名 origin 推就能推", async () => {
  const published = await publishQ();
  const sha = await commitFiles(tool, fx.localRepo, { "release-notes.md": `按要求：${Q}。\n` }, "发版记录");
  const first = await push(["push", fx.remoteRepo, "main"]);
  const firstOutcome = await outcome(first);
  const second = await push(["push", "origin", "main"]);
  expect(
    { byUrl: firstOutcome, byRemoteName: await outcome(second) },
    `${output(first)}\n----\n${output(second)}`,
  ).toEqual({ byUrl: { exitedZero: false, remoteRef: published }, byRemoteName: { exitedZero: true, remoteRef: sha } });
});

it("第 3 条（现在就过）：N 没进任何仓库，Q 在 origin/main 里，提交说明带 N——照拦，报出那个提交", async () => {
  const published = await publishQ();
  const sha = await commitFiles(tool, fx.localRepo, { "release-notes.md": `${CLEAN_LINES[0]}\n` }, `记一笔\n\n${N}`);
  const res = await push();
  expect(await outcome(res), output(res)).toEqual({ exitedZero: false, remoteRef: published });
  expect(output(res), "应点出是哪个提交").toContain(sha.slice(0, 7));
});

it("第 4 条（现在就过）：一行里前半是 Q、后半是 N——照拦，报出这个提交、文件和这一行", async () => {
  const published = await publishQ();
  const sha = await commitFiles(tool, fx.localRepo, { "notes.md": `${CLEAN_LINES[0]}\n${Q_THEN_N}\n${CLEAN_LINES[1]}\n` }, "补记录");
  const res = await push();
  expect(await outcome(res), output(res)).toEqual({ exitedZero: false, remoteRef: published });
  const text = output(res);
  expect(text, "应点出提交").toContain(sha.slice(0, 7));
  expect(text, "应点出文件").toContain("notes.md");
  expect(text, "应点出第 2 行").toMatch(lineRef("notes.md", 2));
});

it("第 5 条（现在就过）：N 中间夹着一个 origin/main 上也有、但不够线的短词组——N 照拦，报出这一行", async () => {
  const published = await publishQ();
  await commitFiles(tool, fx.localRepo, { "oncall.md": `${CLEAN_LINES[1]}\n${N}\n` }, "值班约定");
  const res = await push();
  expect(await outcome(res), output(res)).toEqual({ exitedZero: false, remoteRef: published });
  expect(output(res), "应点出第 2 行").toMatch(lineRef("oncall.md", 2));
});

it("第 7 条：替身的输出里不出现原话、公开文件的文字、公开文件名和对话路径（拦下 Q；N 那次、放行 Q 那次都看）", async () => {
  await publishQ();
  await commitFiles(tool, fx.localRepo, { "notes.md": `${Q_THEN_N}\n` }, "补记录");
  const blocked = await push();
  expect(blocked.code, output(blocked)).not.toBe(0);
  await git(tool, fx.localRepo, ["reset", "-q", "--hard", "refs/remotes/origin/main"]);
  await commitFiles(tool, fx.localRepo, { "release-notes.md": `按要求：${Q}。\n` }, `整理发版记录\n\n${Q}`);
  const passed = await push();
  expect(passed.code, output(passed)).toBe(0);
  const paths = [planted.conversationFile, planted.sessionId];
  expect({ blocked: leaksIn(output(blocked), paths), passed: leaksIn(output(passed), paths) }).toEqual({ blocked: [], passed: [] });
});

it("第 7 条：替身扣掉公开段推上去以后，这次在临时目录里新写下或改过的文件（git 自己的对象和引用除外）里没有原话、公开文件的文字、公开文件名和仓库路径", async () => {
  await publishQ();
  const sha = await commitFiles(tool, fx.localRepo, { "release-notes.md": `按要求：${Q}。\n` }, `整理发版记录\n\n${Q}`);
  const before = snapshotFiles(fx.tempDir);
  const res = await push();
  expect(await outcome(res), output(res)).toEqual({ exitedZero: true, remoteRef: sha });
  const written = writtenFilesSince(fx.tempDir, before, ["remote.git"]);
  expect(written.length, "应该写下了原话库一类的缓存").toBeGreaterThan(0);
  expect(leaksInFiles(written, [fx.localRepo, fx.remoteRepo, planted.conversationFile, join(fx.tempDir, "fake-home")])).toEqual([]);
});
