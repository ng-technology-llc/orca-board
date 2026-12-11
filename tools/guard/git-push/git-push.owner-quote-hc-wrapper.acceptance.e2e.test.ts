// #473 验收预写（#392 乙）：第 5 条「推送替身端到端：hc 外壳里的句子写进提交带出去，不拦；同一句不带外壳的，照拦」。
//
// 做法照 git-push.owner-quote.acceptance.e2e.test.ts（#321）：经替身 `git push` 推到本地裸仓库，
// 只测外面看得到的：退出码、远端 main 有没有被更新。
// 替身照默认规则自己找对话：HOME、XDG_DATA_HOME、XDG_CACHE_HOME 都指到临时目录（摆法见
// tools/guard/owner-quote/owner-quote-shim-test-fixture.ts），这里在同样的默认位置下再加一份 Claude Code 对话、一份 agy 对话：
//   - 第一条交办人消息是 hc 外壳（别的终端转来的），里面一句；
//   - 第二条是交办人自己打的一句（证明替身确实读了这两份对话）。
// 「不带外壳」的那一套对话内容一字不差，只把 hc 的开头标记和 `</hc>` 删掉。
// 夹具里的句子都是编的，不读本机真实对话、缓存和配置。
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { spawnCommand } from "../../testing/fixtures/guard-runner.ts";
import { EXPECTED_SELF_CHECK, plantOwnerQuoteHome, selfCheckFixture, type OwnerQuoteHome } from "../owner-quote/owner-quote-shim-test-fixture.ts";
import { createGitPushFixture, type GitPushFixture } from "./git-push-test-fixture.ts";

/** 外壳里的句子（别的终端转来的）。 */
const RELAYED = {
  claude: "安装包的下载地址统一换成镜像站，原来的地址留着做备用，镜像站连不上的时候自动切回去",
  agy: "数据库的慢查询日志每天早上汇总一次，超过一秒的语句按出现次数排序，前十条发到群里",
} as const;

/** 同一份对话里交办人自己打的句子。 */
const TYPED = {
  claude: "镜像站的事先放一放，我更关心安装完成以后的首次启动时间，你先量一下现在要多少秒",
  agy: "慢查询那个先别发群里，我自己看完再说，你把汇总结果放到共享目录下面就行了，不用通知",
} as const;

const SESSION = {
  claude: "f1a2b3c4-d5e6-4f70-8a91-b2c3d4e5f607",
  agy: "0a1b2c3d-4e5f-4a6b-9c7d-8e9f0a1b2c3d",
} as const;

const OPEN = {
  claude: `<hc from="t3 lead" reach="hc send t3 when done or stuck">`,
  agy: `<hc from="t5 lead-demo">`,
} as const;
const CLOSE = "</hc>";

type Shape = "hc" | "plain";

function wrap(shape: Shape, open: string, inner: string): string {
  return shape === "hc" ? `${open}${inner}${CLOSE}` : inner;
}

function jsonLine(value: unknown): string {
  return `${JSON.stringify(value)}\n`;
}

function writeFileDeep(filePath: string, text: string): void {
  mkdirSync(dirname(filePath), { recursive: true });
  writeFileSync(filePath, text, "utf8");
}

/** 在替身默认会读的位置下加两份对话；shape 为 plain 时删掉 hc 的两个标记，其余一字不差。 */
function plantRelayedConversations(home: OwnerQuoteHome, shape: Shape): void {
  const claudeUser = (content: string): string =>
    jsonLine({ type: "user", sessionId: SESSION.claude, cwd: "/tmp/hc-mirror-repo", message: { role: "user", content } });
  const claudeAi = jsonLine({
    type: "assistant",
    sessionId: SESSION.claude,
    cwd: "/tmp/hc-mirror-repo",
    message: { role: "assistant", content: [{ type: "text", text: "收到，我这就去改。" }] },
  });
  writeFileDeep(
    join(home.homeDir, ".claude", "projects", "-tmp-hc-mirror-repo", `${SESSION.claude}.jsonl`),
    claudeUser(wrap(shape, OPEN.claude, `\n${RELAYED.claude}\n`)) + claudeAi + claudeUser(TYPED.claude) + claudeAi,
  );

  const xdgDataHome = home.env["XDG_DATA_HOME"];
  if (xdgDataHome === undefined) throw new Error("原话夹具没给 XDG_DATA_HOME");
  const agyUser = (index: number, request: string): string =>
    jsonLine({
      step_index: index,
      type: "USER_INPUT",
      status: "DONE",
      content: `<USER_REQUEST>${request}</USER_REQUEST>\n<ADDITIONAL_METADATA>cursor on line 1</ADDITIONAL_METADATA>`,
    });
  const agyAi = (index: number): string => jsonLine({ step_index: index, type: "PLANNER_RESPONSE", status: "DONE", content: "好的。" });
  writeFileDeep(
    join(xdgDataHome, "agy-swap", "sessions", "slot-a", "antigravity-cli", "brain", SESSION.agy, ".system_generated", "logs", "transcript.jsonl"),
    agyUser(0, `\n${wrap(shape, OPEN.agy, RELAYED.agy)}\n`) + agyAi(1) + agyUser(2, TYPED.agy) + agyAi(3),
  );
}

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

function push(): Promise<PushResult> {
  return spawnCommand({ bin: fx.shimGit, args: ["push", "origin", "main"], cwd: fx.localRepo, env });
}

function output(res: PushResult): string {
  return `${res.stderr}\n${res.stdout}`;
}

/** 一次推送外面看得到的结果：退出码是不是 0、远端 main 指到哪个提交。 */
async function outcome(res: PushResult): Promise<{ readonly exitedZero: boolean; readonly remoteMain: string }> {
  return { exitedZero: res.code === 0, remoteMain: await fx.remoteRef() };
}

it("第 5 条：夹具自检——#321 原有的默认位置对话照旧挑出 4 句原话、参考比对判得对", () => {
  expect(selfCheckFixture(home)).toEqual(EXPECTED_SELF_CHECK);
});

it("第 5 条：hc 外壳里的句子写进提交说明（Claude Code 转来的）和新增的一行（agy 转来的），推得上去；同一份对话里交办人自己打的句子照拦", async () => {
  plantRelayedConversations(home, "hc");
  const relayedSha = await fx.commitFile("mirror.md", `按要求：${RELAYED.agy}。\n`, `调整安装源\n\n按要求：${RELAYED.claude}。`);
  const relayed = await push();
  const relayedOutcome = await outcome(relayed);

  await fx.commitFile("startup.md", `按要求：${TYPED.claude}。\n`, "记一下启动时间");
  const typedClaude = await push();
  const typedClaudeOutcome = await outcome(typedClaude);

  await fx.gitLocal(["reset", "-q", "--hard", relayedSha]);
  await fx.commitFile("slow-query.md", `按要求：${TYPED.agy}。\n`, "慢查询汇总");
  const typedAgy = await push();
  const typedAgyOutcome = await outcome(typedAgy);

  expect(
    { relayed: relayedOutcome, typedClaude: typedClaudeOutcome, typedAgy: typedAgyOutcome },
    [relayed, typedClaude, typedAgy].map(output).join("\n----\n"),
  ).toEqual({
    relayed: { exitedZero: true, remoteMain: relayedSha },
    typedClaude: { exitedZero: false, remoteMain: relayedSha },
    typedAgy: { exitedZero: false, remoteMain: relayedSha },
  });
});

it("第 5 条：同一句放在不带外壳的交办人消息里（对话其余一字不差），写进提交说明或新增的一行，照拦、远端不变", async () => {
  plantRelayedConversations(home, "plain");
  const remoteBefore = await fx.remoteRef();
  await fx.commitFile("notes.md", "安装源和慢查询的事都记下了\n", `调整安装源\n\n按要求：${RELAYED.claude}。`);
  const inMessage = await push();
  const inMessageOutcome = await outcome(inMessage);

  await fx.gitLocal(["reset", "-q", "--hard", remoteBefore]);
  await fx.commitFile("slow-query.md", `按要求：${RELAYED.agy}。\n`, "慢查询汇总");
  const inFile = await push();
  const inFileOutcome = await outcome(inFile);

  expect({ inMessage: inMessageOutcome, inFile: inFileOutcome }, [inMessage, inFile].map(output).join("\n----\n")).toEqual({
    inMessage: { exitedZero: false, remoteMain: remoteBefore },
    inFile: { exitedZero: false, remoteMain: remoteBefore },
  });
});
