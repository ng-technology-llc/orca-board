// #474（#392 甲）验收预写：gh 替身查原话时，先扣掉「当前目录所在仓库里、网址指向 gh 目标仓库的那个远端，
// 本地记下的 main（refs/remotes/<远端名>/main）已跟踪文件里原样有的、够线的段落」，剩下的照现在的规则判。
//
// 做法照 outbound-github.owner-quote.acceptance.e2e.test.ts：起替身启动脚本（tools/check-outbound-github.ts），真 gh 换成假脚本，
// 假脚本把收到的参数逐个记进文件。只测外面看得到的：退出码、假的真 gh 有没有被调、收到的参数、输出、临时目录里写下的文件。
// 夹具不联网：远端网址写成 https://github.com/<造的组织>/<造的仓库>.git（和两种 ssh 写法），远端引用用 git update-ref 造出来。
// 子进程 HOME、XDG_* 都指到临时目录，对话照默认位置摆（见 tools/guard/owner-quote/owner-quote-public-main-test-fixture.ts）；
// 另给 ORCA_BOARD_REAL_GIT 和 PATH 里的真 git，不读本机全局 git 配置；GIT_CEILING_DIRECTORIES 设成临时目录的上一级。
//
// gh 的目标仓库：带 -R 时就是 -R 指的；不带 -R 时只在「只有 origin 一个远端」的仓库里跑，目标就是 origin 指的那个仓库。
// 第 3 条前四种（只在本地没推的提交里、只在远端非 main 分支上、不在 git 仓库里、-R 到别的仓库）先看照拦，再做对照：
// 同一条命令换到「origin/main 有 Q」的仓库里（或 -R 改回那个仓库）就放行——证明拦下是因为这个条件，不是根本没扣。
// 第 3 条「N」、第 4 条、第 5 条是「照拦」类钉子，功能没做时也过。
import { mkdirSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import {
  buildFakePrivateConfigToml,
  createIsolatedToolBin,
  spawnCommand,
  writeExecutableScript,
} from "../../testing/fixtures/guard-runner.ts";
import {
  CLEAN_LINES,
  EXPECTED_PUBLIC_MAIN_SELF_CHECK,
  GH_REPOS,
  GIT_ISOLATION_ENV,
  N,
  PUBLIC_FILE,
  Q,
  Q_THEN_N,
  Q_VARIANTS,
  ghSlug,
  git,
  httpsUrl,
  leaksIn,
  leaksInFiles,
  makeGhRepo,
  plantConversations,
  scpUrl,
  selfCheckPublicMainFixture,
  snapshotFiles,
  sshUrl,
  writtenFilesSince,
  type GitTool,
  type PlantedConversations,
} from "../owner-quote/owner-quote-public-main-test-fixture.ts";
import { OUTBOUND_GH_SCRIPT } from "./outbound-gh-test-fixture.ts";

// 假的真 gh 按行记参数，所以放行的命令行参数里不放换行（多行正文走 --body-file）。
const ARG_SEP = "\u001f";

interface Ctx {
  readonly tempDir: string;
  readonly planted: PlantedConversations;
  readonly tool: GitTool;
  readonly toolBinDir: string;
  readonly gitleaksPath: string;
  readonly privateConfigPath: string;
  readonly shimBin: string;
  readonly realGhPath: string;
  readonly recordFile: string;
  readonly repos: {
    /** 只有 origin 一个远端（https 写法，指向 pub-notes），origin/main 有 Q。 */
    readonly solo: string;
    /** origin（https，pub-notes）、mirror（scp 式 ssh，pub-notes-scp）、mirror2（ssh://，pub-notes-sshurl）的 main 都有 Q；
     * upstream（https，side-tools）的 main 没有 Q。 */
    readonly multi: string;
    /** origin 指向 pub-notes，origin/main 没有 Q；本地 main 多一个带 Q、没推过的提交。 */
    readonly unpushed: string;
    /** origin 指向 pub-notes，origin/main 没有 Q；refs/remotes/origin/docs-draft 有 Q。 */
    readonly branchOnly: string;
    /** 不是 git 仓库。 */
    readonly plain: string;
  };
}

let ctx: Ctx | undefined;

beforeAll(async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "orca-gh-public-main-"));
  const homeDir = join(tempDir, "fake-home");
  const planted = plantConversations({ tempDir, homeDir });
  const tools = await createIsolatedToolBin({ dir: join(tempDir, "tool-bin"), hostEnv: process.env, includeGit: true, includeGitleaks: true });
  if (tools.realGitPath === null || tools.gitleaksPath === null) throw new Error("测试环境缺少真 git 或 gitleaks");
  const privateConfigPath = join(tempDir, "fake-gitleaks-private.toml");
  await writeFile(privateConfigPath, buildFakePrivateConfigToml(), "utf8");

  const shimDir = join(tempDir, "shim-bin");
  const realDir = join(tempDir, "real-bin");
  mkdirSync(shimDir);
  mkdirSync(realDir);
  const recordFile = join(tempDir, "real-gh-calls.log");
  const shimBin = join(shimDir, "gh");
  await writeExecutableScript(shimBin, `#!/usr/bin/env bash\nexec env ORCA_BOARD_GH_SHIM="$0" "${process.execPath}" "${OUTBOUND_GH_SCRIPT}" "$@"\n`);
  const realGhPath = join(realDir, "gh");
  await writeExecutableScript(
    realGhPath,
    [
      "#!/usr/bin/env bash",
      `{ first=1; for a in "$@"; do if [ "$first" = 1 ]; then first=0; else printf '\\037'; fi; printf '%s' "$a"; done; printf '\\n'; } >> "${recordFile}"`,
      "exit 0",
      "",
    ].join("\n"),
  );

  const tool: GitTool = { realGitPath: tools.realGitPath, env: { PATH: tools.binDir, HOME: homeDir, ...GIT_ISOLATION_ENV } };
  const repos = {
    solo: join(tempDir, "solo"),
    multi: join(tempDir, "multi"),
    unpushed: join(tempDir, "unpushed"),
    branchOnly: join(tempDir, "branch-only"),
    plain: join(tempDir, "plain"),
  };
  await makeGhRepo(tool, repos.solo, { remotes: [{ name: "origin", url: httpsUrl(GH_REPOS.httpsQ), mainHasQ: true }] });
  await makeGhRepo(tool, repos.multi, {
    remotes: [
      { name: "origin", url: httpsUrl(GH_REPOS.httpsQ), mainHasQ: true },
      { name: "mirror", url: scpUrl(GH_REPOS.scpQ), mainHasQ: true },
      { name: "mirror2", url: sshUrl(GH_REPOS.sshUrlQ), mainHasQ: true },
      { name: "upstream", url: httpsUrl(GH_REPOS.otherClean), mainHasQ: false },
    ],
  });
  await makeGhRepo(tool, repos.unpushed, { remotes: [{ name: "origin", url: httpsUrl(GH_REPOS.httpsQ), mainHasQ: false }], localMainHasQ: true });
  await makeGhRepo(tool, repos.branchOnly, {
    remotes: [{ name: "origin", url: httpsUrl(GH_REPOS.httpsQ), mainHasQ: false, extraBranchesWithQ: ["docs-draft"] }],
  });
  mkdirSync(repos.plain);

  ctx = {
    tempDir,
    planted,
    tool,
    toolBinDir: tools.binDir,
    gitleaksPath: tools.gitleaksPath,
    privateConfigPath,
    shimBin,
    realGhPath,
    recordFile,
    repos,
  };
});

afterAll(async () => {
  if (ctx !== undefined) await rm(ctx.tempDir, { recursive: true, force: true });
});

beforeEach(async () => {
  await writeFile(get().recordFile, "", "utf8");
});

function get(): Ctx {
  if (ctx === undefined) throw new Error("夹具没建好");
  return ctx;
}

type GhResult = Awaited<ReturnType<typeof spawnCommand>>;

function shimEnv(extra: Readonly<Record<string, string>> = {}): Record<string, string | undefined> {
  const c = get();
  return {
    PATH: [dirname(c.shimBin), dirname(c.realGhPath), c.toolBinDir].join(delimiter),
    ...c.planted.env,
    ...GIT_ISOLATION_ENV,
    GIT_CEILING_DIRECTORIES: dirname(c.tempDir),
    ORCA_BOARD_REAL_GH: c.realGhPath,
    ORCA_BOARD_REAL_GIT: c.tool.realGitPath,
    ORCA_BOARD_GITLEAKS_BIN: c.gitleaksPath,
    ORCA_BOARD_PRIVATE_GITLEAKS: c.privateConfigPath,
    ...extra,
  };
}

function output(res: GhResult): string {
  return `${res.stderr}\n${res.stdout}`;
}

async function realGhCalls(): Promise<readonly (readonly string[])[]> {
  const text = await readFile(get().recordFile, "utf8");
  return text
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => line.split(ARG_SEP));
}

interface Outcome {
  readonly exitCode: number | null;
  /** 这一次调用里假的真 gh 收到的调用。 */
  readonly realGhCalls: readonly (readonly string[])[];
}

interface Run {
  readonly outcome: Outcome;
  readonly output: string;
}

/** 在 cwd 里经替身跑一次 gh；只记这一次新增的真 gh 调用。 */
async function gh(cwd: string, args: readonly string[], extraEnv: Readonly<Record<string, string>> = {}): Promise<Run> {
  const before = (await realGhCalls()).length;
  const res = await spawnCommand({ bin: get().shimBin, args, cwd, env: shimEnv(extraEnv) });
  const calls = (await realGhCalls()).slice(before);
  return { outcome: { exitCode: res.code, realGhCalls: calls }, output: output(res) };
}

/** 拦下：退出码 1，真 gh 没被调。 */
const BLOCKED: Outcome = { exitCode: 1, realGhCalls: [] };

/** 放行：退出码跟假的真 gh 一样是 0，真 gh 只被调一次、参数原样。 */
function passedThrough(args: readonly string[]): Outcome {
  return { exitCode: 0, realGhCalls: [[...args]] };
}

async function bodyFile(name: string, lines: readonly string[]): Promise<string> {
  const filePath = join(get().tempDir, name);
  await writeFile(filePath, `${lines.join("\n")}\n`, "utf8");
  return filePath;
}

const Q_BODY = Q_VARIANTS[0]?.text ?? "";

it("第 2 条：夹具自检——对话里挑出 Q、N 两句、判得对；各仓库的远端引用造得对", async () => {
  const c = get();
  expect(selfCheckPublicMainFixture(c.planted.conversationFile)).toEqual(EXPECTED_PUBLIC_MAIN_SELF_CHECK);
  const hasQ = async (repo: string, ref: string): Promise<boolean> => {
    const res = await spawnCommand({ bin: c.tool.realGitPath, args: ["show", `${ref}:${PUBLIC_FILE}`], cwd: repo, env: c.tool.env });
    return res.code === 0 && res.stdout.includes(Q);
  };
  expect({
    solo: [await git(c.tool, c.repos.solo, ["remote"]), await hasQ(c.repos.solo, "refs/remotes/origin/main")],
    multi: [
      await hasQ(c.repos.multi, "refs/remotes/origin/main"),
      await hasQ(c.repos.multi, "refs/remotes/mirror/main"),
      await hasQ(c.repos.multi, "refs/remotes/mirror2/main"),
      await hasQ(c.repos.multi, "refs/remotes/upstream/main"),
    ],
    unpushed: [await hasQ(c.repos.unpushed, "refs/remotes/origin/main"), await hasQ(c.repos.unpushed, "main")],
    branchOnly: [await hasQ(c.repos.branchOnly, "refs/remotes/origin/main"), await hasQ(c.repos.branchOnly, "refs/remotes/origin/docs-draft")],
  }).toEqual({
    solo: ["origin", true],
    multi: [true, true, true, false],
    unpushed: [false, true],
    branchOnly: [false, true],
  });
});

it("第 2 条：当前仓库只有 origin（https 写法）指向目标仓库、它的 main 有 Q，不带 -R 发工单正文带 Q——不拦", async () => {
  const args = ["issue", "create", "--title", "发版记录", "--body", Q_BODY];
  const run = await gh(get().repos.solo, args);
  expect(run.outcome, run.output).toEqual(passedThrough(args));
});

it("第 2 条：同上，不带 -R 发 PR 正文带 Q（加列表符）——不拦", async () => {
  const args = ["pr", "create", "--title", "发版记录", "--body", Q_VARIANTS[1]?.text ?? ""];
  const run = await gh(get().repos.solo, args);
  expect(run.outcome, run.output).toEqual(passedThrough(args));
});

it("第 2 条：同上，不带 -R 用 --body-file 改工单正文，文件里 Q 的几种写法各占一行——不拦", async () => {
  const file = await bodyFile("issue-body.md", ["## 记录", CLEAN_LINES[0], ...Q_VARIANTS.map((v) => v.text), CLEAN_LINES[1]]);
  const args = ["issue", "edit", "5", "--body-file", file];
  const run = await gh(get().repos.solo, args);
  expect(run.outcome, run.output).toEqual(passedThrough(args));
});

it("第 2 条：仓库有几个远端，-R 指向 https 写法的远端（main 有 Q）发工单正文带 Q 不拦；同样内容 -R 发到另一个仓库（有远端但它的 main 没有 Q、或根本没有远端指向它）照拦", async () => {
  const c = get();
  const target = ["issue", "create", "-R", ghSlug(GH_REPOS.httpsQ), "--title", "发版记录", "--body", Q_BODY];
  const other = ["issue", "create", "-R", ghSlug(GH_REPOS.otherClean), "--title", "发版记录", "--body", Q_BODY];
  const unknown = ["issue", "create", "-R", ghSlug(GH_REPOS.unknown), "--title", "发版记录", "--body", Q_BODY];
  const runs = { target: await gh(c.repos.multi, target), other: await gh(c.repos.multi, other), unknown: await gh(c.repos.multi, unknown) };
  expect(
    { target: runs.target.outcome, other: runs.other.outcome, unknown: runs.unknown.outcome },
    Object.values(runs).map((r) => r.output).join("\n----\n"),
  ).toEqual({ target: passedThrough(target), other: BLOCKED, unknown: BLOCKED });
});

it("第 2 条：-R 指向 ssh 写法的远端（git@github.com:组织/仓库.git、ssh://git@github.com/组织/仓库.git），它们的 main 有 Q——发 PR、工单正文带 Q 不拦", async () => {
  const c = get();
  const scp = ["pr", "create", "-R", ghSlug(GH_REPOS.scpQ), "--title", "发版记录", "--body", Q_BODY];
  const sshUrlArgs = ["issue", "create", "-R", ghSlug(GH_REPOS.sshUrlQ), "--title", "发版记录", "--body", Q_VARIANTS[3]?.text ?? ""];
  const runs = { scp: await gh(c.repos.multi, scp), sshUrl: await gh(c.repos.multi, sshUrlArgs) };
  expect(
    { scp: runs.scp.outcome, sshUrl: runs.sshUrl.outcome },
    `${runs.scp.output}\n----\n${runs.sshUrl.output}`,
  ).toEqual({ scp: passedThrough(scp), sshUrl: passedThrough(sshUrlArgs) });
});

/** 第 3 条对照：同一条命令在这里跑一次、在 solo 仓库（origin/main 有 Q）里再跑一次，返回两次的结果和期望。 */
async function hereVsSolo(cwd: string, args: readonly string[]): Promise<{ actual: unknown; expected: unknown; output: string }> {
  const here = await gh(cwd, args);
  const solo = await gh(get().repos.solo, args);
  return {
    actual: { here: here.outcome, controlInSolo: solo.outcome },
    expected: { here: BLOCKED, controlInSolo: passedThrough(args) },
    output: `${here.output}\n----\n${solo.output}`,
  };
}

it("第 3 条：Q 只在本地没推的提交里（本地 main 有、origin/main 没有）——照拦；对照：同一条命令在 origin/main 有 Q 的仓库里放行", async () => {
  const r = await hereVsSolo(get().repos.unpushed, ["issue", "create", "-R", ghSlug(GH_REPOS.httpsQ), "--title", "发版记录", "--body", Q_BODY]);
  expect(r.actual, r.output).toEqual(r.expected);
});

it("第 3 条：Q 只在远端的非 main 分支上（refs/remotes/origin/docs-draft 有、origin/main 没有）——照拦；对照同上", async () => {
  const r = await hereVsSolo(get().repos.branchOnly, ["issue", "create", "-R", ghSlug(GH_REPOS.httpsQ), "--title", "发版记录", "--body", Q_BODY]);
  expect(r.actual, r.output).toEqual(r.expected);
});

it("第 3 条：不在 git 仓库里跑 gh（-R 指向的仓库别处有公开的 main）——照拦；对照同上", async () => {
  const r = await hereVsSolo(get().repos.plain, ["issue", "create", "-R", ghSlug(GH_REPOS.httpsQ), "--title", "发版记录", "--body", Q_BODY]);
  expect(r.actual, r.output).toEqual(r.expected);
});

it("第 3 条（现在就过）：N 没进任何仓库——在 origin/main 有 Q 的仓库里用 --body-file 发评论带 N，照拦", async () => {
  const file = await bodyFile("comment-n.md", [CLEAN_LINES[0], N]);
  const run = await gh(get().repos.solo, ["issue", "comment", "7", "--body-file", file]);
  expect(run.outcome, run.output).toEqual(BLOCKED);
});

it("第 4 条（现在就过）：正文一行里前半是 Q、后半是 N——照拦，报出这一行", async () => {
  const file = await bodyFile("q-then-n.md", [CLEAN_LINES[0], Q_THEN_N, CLEAN_LINES[1]]);
  const run = await gh(get().repos.solo, ["issue", "create", "--title", "发版记录", "--body-file", file]);
  expect(run.outcome, run.output).toEqual(BLOCKED);
  expect(run.output, "应点出第 2 行").toMatch(/第\s*2\s*行/u);
});

it("第 5 条（现在就过）：N 中间夹着一个 origin/main 上也有、但不够线的短词组——PR 正文带 N 照拦", async () => {
  const run = await gh(get().repos.solo, ["pr", "create", "--title", "值班约定", "--body", N]);
  expect(run.outcome, run.output).toEqual(BLOCKED);
});

it("第 7 条：替身的输出里不出现原话、公开文件的文字、公开文件名、仓库和对话路径（拦下 Q；N 那次、放行 Q 那次都看）", async () => {
  const c = get();
  const file = await bodyFile("privacy.md", [Q_THEN_N]);
  const blocked = await gh(c.repos.solo, ["issue", "comment", "7", "--body-file", file]);
  const passed = await gh(c.repos.solo, ["issue", "comment", "7", "--body", Q_BODY]);
  expect({ blocked: blocked.outcome.exitCode, passed: passed.outcome.exitCode }, `${blocked.output}\n----\n${passed.output}`).toEqual({ blocked: 1, passed: 0 });
  const paths = [c.repos.solo, c.planted.conversationFile, c.planted.sessionId];
  expect({ blocked: leaksIn(blocked.output, paths), passed: leaksIn(passed.output, paths) }).toEqual({ blocked: [], passed: [] });
});

it("第 7 条：换一个新仓库、新的缓存目录，替身扣掉公开段放行以后，这次在临时目录里新写下或改过的文件（git 自己的对象和引用除外）里没有原话、公开文件的文字、公开文件名和仓库路径", async () => {
  const c = get();
  const repo = join(c.tempDir, "fresh");
  await makeGhRepo(c.tool, repo, { remotes: [{ name: "origin", url: httpsUrl(GH_REPOS.httpsQ), mainHasQ: true }] });
  const freshCache = join(c.tempDir, "fresh-xdg-cache");
  mkdirSync(freshCache);
  const args = ["issue", "create", "--title", "发版记录", "--body", Q_BODY];
  const before = snapshotFiles(c.tempDir);
  const run = await gh(repo, args, { XDG_CACHE_HOME: freshCache });
  expect(run.outcome, run.output).toEqual(passedThrough(args));
  const written = writtenFilesSince(c.tempDir, before).filter((f) => f.rel !== "real-gh-calls.log");
  expect(written.length, "应该写下了原话库一类的缓存").toBeGreaterThan(0);
  expect(leaksInFiles(written, [repo, c.planted.conversationFile, c.planted.homeDir])).toEqual([]);
});
