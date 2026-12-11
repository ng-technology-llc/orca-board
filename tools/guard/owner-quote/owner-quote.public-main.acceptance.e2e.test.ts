// #474（#392 甲）验收预写：`owner-quote check --repo <目录>` 按那个仓库本地记下的远端 main 扣掉公开段（第 6 条），
// 缓存里只有哈希和数字、输出里不出现原话和路径（第 7 条），文档写明扣哪份 main（第 8 条）。
//
// 只测外面看得到的：`node tools/guard/owner-quote/owner-quote.ts update|check` 的退出码、那一行 JSON、两路输出、
// 这次命令在临时目录里写下的文件（不管放在 --cache-dir、XDG_CACHE_HOME、仓库 .git 里还是别处），以及两份文档的内容。
// 夹具摆法见 owner-quote-public-main-test-fixture.ts 和 owner-quote-role-test-fixture.ts；子进程 HOME、XDG_* 都指到临时目录，
// PATH 只放真 git 等基础命令，另给 ORCA_BOARD_REAL_GIT，不读本机全局 git 配置。
//
// 夹具仓库：先把带 Q 的公开文件推到本地 bare 远端（refs/remotes/origin/main 有 Q），再在本地 main 上删掉这份文件并提交
// （本地 main、工作区都没有 Q）——只有按「本地记下的远端 main」扣才判得对。
//
// 第 7 条里「已有测试全过、条数不减」判单时跑全量比条数（基线见提交说明）；第 9 条负责人量，第 10 条判单时看，都不写成测试。
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createIsolatedToolBin } from "../../testing/fixtures/guard-runner.ts";
import {
  EXPECTED_PUBLIC_MAIN_SELF_CHECK,
  GIT_ISOLATION_ENV,
  N,
  PUBLIC_FILE,
  Q,
  Q_THEN_N,
  Q_VARIANTS,
  commitFiles,
  conversationText,
  git,
  leaksIn,
  leaksInFiles,
  publicFileText,
  selfCheckPublicMainFixture,
  snapshotFiles,
  writtenFilesSince,
  type GitTool,
} from "./owner-quote-public-main-test-fixture.ts";
import { createRoleWorkspace, type RoleWorkspace } from "./owner-quote-role-test-fixture.ts";
import { parseCheckLine, removeWorkspace, rootAndCacheArgs, runRaw, type CliRun } from "./owner-quote-test-fixture.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");
const SESSION = "1f4c7a92-5e38-4b06-9d21-8a3e6c0b7f45";

interface Ctx {
  readonly ws: RoleWorkspace;
  readonly conversationFile: string;
  readonly repoDir: string;
  readonly remoteDir: string;
  readonly plainDir: string;
}

let ctx: Ctx | undefined;

beforeEach(async () => {
  const base = createRoleWorkspace();
  const conversationFile = join(base.claudeRoot, "projects", "-tmp-public-main", `${SESSION}.jsonl`);
  mkdirSync(join(conversationFile, ".."), { recursive: true });
  writeFileSync(conversationFile, conversationText(SESSION, "/tmp/public-main"), "utf8");

  const tools = await createIsolatedToolBin({ dir: join(base.dir, "tool-bin"), hostEnv: process.env, includeGit: true });
  if (tools.realGitPath === null) throw new Error("测试环境缺少真 git");
  const ws: RoleWorkspace = {
    ...base,
    env: { ...base.env, PATH: tools.binDir, ORCA_BOARD_REAL_GIT: tools.realGitPath, ...GIT_ISOLATION_ENV },
  };
  const tool: GitTool = { realGitPath: tools.realGitPath, env: ws.env };

  const remoteDir = join(base.dir, "pub-remote.git");
  const repoDir = join(base.dir, "pub-repo");
  const plainDir = join(base.dir, "not-a-repo");
  for (const d of [remoteDir, repoDir, plainDir]) mkdirSync(d, { recursive: true });
  await git(tool, remoteDir, ["init", "--bare", "-q", "-b", "main"]);
  await git(tool, repoDir, ["init", "-q", "-b", "main"]);
  await git(tool, repoDir, ["remote", "add", "origin", remoteDir]);
  await commitFiles(tool, repoDir, { "README.md": "初始干净内容\n", [PUBLIC_FILE]: publicFileText() }, "公开笔记");
  await git(tool, repoDir, ["push", "-q", "-u", "origin", "main"]);
  await git(tool, repoDir, ["rm", "-q", "--", PUBLIC_FILE]);
  await git(tool, repoDir, ["-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-q", "-m", "本地删掉公开笔记（没推）"]);
  ctx = { ws, conversationFile, repoDir, remoteDir, plainDir };
});

afterEach(() => {
  removeWorkspace(ctx?.ws);
  ctx = undefined;
});

function get(): Ctx {
  if (ctx === undefined) throw new Error("夹具没建好");
  return ctx;
}

function run(sub: "update" | "check", extra: readonly string[], stdinText: string): Promise<CliRun> {
  const c = get();
  return runRaw(c.ws, [sub, ...rootAndCacheArgs(c.ws), ...extra], stdinText);
}

interface Verdict {
  readonly exitCode: number | null;
  readonly matched: boolean;
}

async function check(text: string, extra: readonly string[]): Promise<Verdict> {
  const res = await run("check", extra, text);
  try {
    return { exitCode: res.exitCode, matched: parseCheckLine(res).matched };
  } catch (err: unknown) {
    throw new Error(`check 输出不对（退出码 ${String(res.exitCode)}；stderr：${res.stderr.slice(0, 800)}）：${String(err)}`, { cause: err });
  }
}

const FOUND: Verdict = { exitCode: 1, matched: true };
const NOT_FOUND: Verdict = { exitCode: 0, matched: false };

it("第 6 条：夹具自检——对话里挑出 Q、N 两句，Q 的几种写法和 Q；N 现在都查得到，N 去掉短词组后查不到", async () => {
  const c = get();
  expect(selfCheckPublicMainFixture(c.conversationFile)).toEqual(EXPECTED_PUBLIC_MAIN_SELF_CHECK);
  const tool: GitTool = { realGitPath: c.ws.env["ORCA_BOARD_REAL_GIT"] ?? "", env: c.ws.env };
  expect({
    originMainHasQ: (await git(tool, c.repoDir, ["show", `refs/remotes/origin/main:${PUBLIC_FILE}`])).includes(Q),
    localMainTracksPublicFile: (await git(tool, c.repoDir, ["ls-tree", "-r", "--name-only", "main"])).split("\n").includes(PUBLIC_FILE),
  }).toEqual({ originMainHasQ: true, localMainTracksPublicFile: false });
});

it("第 6 条：check --repo <夹具仓库> 查 Q 输出 matched:false（退出码 0）；不带 --repo 输出 matched:true（退出码 1）", async () => {
  const c = get();
  await run("update", [], "");
  const text = Q_VARIANTS[0]?.text ?? "";
  expect({
    withRepo: await check(text, ["--repo", c.repoDir]),
    withoutRepo: await check(text, []),
  }).toEqual({ withRepo: NOT_FOUND, withoutRepo: FOUND });
});

it.each(Q_VARIANTS)("第 6 条：check --repo <夹具仓库> 查 Q 的写法「$label」也输出 matched:false", async (variant) => {
  expect(await check(variant.text, ["--repo", get().repoDir])).toEqual(NOT_FOUND);
});

it("第 6 条：check --repo=<夹具仓库>（等号写法）查 Q 输出 matched:false", async () => {
  expect(await check(Q_VARIANTS[0]?.text ?? "", [`--repo=${get().repoDir}`])).toEqual(NOT_FOUND);
});

it("第 6 条（第 3、4 条的命令行版）：带 --repo 查 N、查前半 Q 后半 N 的一行，照样 matched:true", async () => {
  const c = get();
  expect({
    n: await check(N, ["--repo", c.repoDir]),
    qThenN: await check(Q_THEN_N, ["--repo", c.repoDir]),
  }).toEqual({ n: FOUND, qThenN: FOUND });
});

it("第 7 条：update、check --repo 跑过以后，这次在临时目录里新写下或改过的文件里没有原话、公开文件的文字、公开文件名和仓库路径（只有哈希和数字）", async () => {
  const c = get();
  const before = snapshotFiles(c.ws.dir);
  await run("update", [], "");
  const results = [
    await check(Q_VARIANTS[0]?.text ?? "", ["--repo", c.repoDir]),
    await check(N, ["--repo", c.repoDir]),
    await check(Q_THEN_N, ["--repo", c.repoDir]),
  ];
  expect(results).toEqual([NOT_FOUND, FOUND, FOUND]);
  const written = writtenFilesSince(c.ws.dir, before, ["pub-remote.git"]);
  expect(written.length, "应该写下了原话库一类的缓存").toBeGreaterThan(0);
  expect(leaksInFiles(written, [c.repoDir, c.remoteDir, c.conversationFile, REPO_ROOT])).toEqual([]);
});

it("第 7 条：update、check --repo（查到、查不到、--repo 指向不是 git 仓库的目录）的标准输出和标准错误里没有原话、公开文件的文字、公开文件名和路径", async () => {
  const c = get();
  const runs: { readonly label: string; readonly res: CliRun }[] = [
    { label: "update", res: await run("update", [], "") },
    { label: "check --repo 查 Q", res: await run("check", ["--repo", c.repoDir], Q_VARIANTS[0]?.text ?? "") },
    { label: "check --repo 查 N", res: await run("check", ["--repo", c.repoDir], N) },
    { label: "check --repo 查 Q；N", res: await run("check", ["--repo", c.repoDir], Q_THEN_N) },
    { label: "check --repo 不是 git 仓库", res: await run("check", ["--repo", c.plainDir], Q_VARIANTS[0]?.text ?? "") },
  ];
  const paths = [c.repoDir, c.remoteDir, c.plainDir, c.conversationFile, c.ws.dir];
  const leaks = runs.flatMap((r) => leaksIn(`${r.res.stdout}\n${r.res.stderr}`, paths).map((l) => `${r.label}：${l}`));
  expect(leaks).toEqual([]);
  expect(parseCheckLine(runs[1]?.res ?? { exitCode: null, stdout: "", stderr: "" }).matched, "check --repo 查 Q 应正常输出一行结果").toBe(false);
});

/** 文档里以 # 开头的标题切成节，返回含 needle 的那几节全文。 */
function sectionsContaining(doc: string, needle: RegExp): readonly string[] {
  const sections: string[] = [];
  let current: string[] = [];
  for (const line of doc.split("\n")) {
    if (/^#{1,6}\s/u.test(line) && current.length > 0) {
      sections.push(current.join("\n"));
      current = [];
    }
    current.push(line);
  }
  sections.push(current.join("\n"));
  return sections.filter((s) => needle.test(s));
}

const DOCS = ["docs/push-guard.md", "docs/outbound-guard.md"] as const;
const WHICH_MAIN = /refs\/remotes\/[^\s`)]*\/main/u;

it.each(DOCS)(
  "第 8 条：%s 有一节写明扣哪份 main（写出 refs/remotes/<远端>/main）、什么算原样（已跟踪文件、不短于 20 个单位）、什么时候不扣（写出「不扣」）",
  (doc) => {
    const text = readFileSync(join(REPO_ROOT, doc), "utf8");
    const sections = sectionsContaining(text, WHICH_MAIN);
    const covered = sections.some((s) => s.includes("已跟踪") && /20/u.test(s) && s.includes("不扣"));
    expect({ mentionsWhichMain: sections.length > 0, sameSectionCoversWhatAndWhenNot: covered }).toEqual({
      mentionsWhichMain: true,
      sameSectionCoversWhatAndWhenNot: true,
    });
  },
);
