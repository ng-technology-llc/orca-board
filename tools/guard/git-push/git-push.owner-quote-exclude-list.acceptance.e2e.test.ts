// #371 验收预写（307-5）：第 3 条里「清单格式写错时，替身照『查不了就不放行』处理」——git 替身（推送前检查）这一侧。
//
// 做法照 git-push.owner-quote.acceptance.e2e.test.ts（#321）：经替身 `git push` 推到本地裸仓库，
// 只测外面看得到的：退出码、远端 main 有没有被更新、输出里有没有清单路径。
// 替身照默认规则自己找对话和清单：HOME、XDG_DATA_HOME、XDG_CACHE_HOME、XDG_CONFIG_HOME 都指到临时目录，
// 夹具对话摆法见 tools/guard/owner-quote/owner-quote-shim-test-fixture.ts，
// 清单放在默认位置 $XDG_CONFIG_HOME/orca-board/owner-quote-exclude.txt，每行写法见 tools/guard/owner-quote/owner-quote-role-test-fixture.ts。
// 先用一份写对的清单证明替身确实读了默认位置的清单（清单里的会话跳过、别的照查），再把清单写错，干净的提交也要拦下。
// 夹具里的原话都是编的，不读本机真实对话、缓存和配置。
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { XDG_CONFIG_HOME_ENV } from "@orca-board/host-runtime";
import { afterEach, beforeEach, expect, it } from "vitest";
import { spawnCommand } from "../../testing/fixtures/guard-runner.ts";
import { defaultExcludeFileIn, writeExcludeList } from "../owner-quote/owner-quote-role-test-fixture.ts";
import {
  CLEAN_TEXTS,
  EXPECTED_SELF_CHECK,
  QUOTE,
  plantOwnerQuoteHome,
  selfCheckFixture,
  type OwnerQuoteHome,
} from "../owner-quote/owner-quote-shim-test-fixture.ts";
import { createGitPushFixture, type GitPushFixture } from "./git-push-test-fixture.ts";

let fx: GitPushFixture;
let home: OwnerQuoteHome;
let env: Record<string, string | undefined>;
let xdgConfigHome: string;
let excludeFile: string;

beforeEach(async () => {
  fx = await createGitPushFixture();
  const homeDir = fx.baseEnv["HOME"];
  if (homeDir === undefined) throw new Error("git 推送夹具没给 HOME");
  home = plantOwnerQuoteHome({ tempDir: fx.tempDir, homeDir });
  xdgConfigHome = join(fx.tempDir, "xdg-config");
  mkdirSync(xdgConfigHome, { recursive: true });
  excludeFile = defaultExcludeFileIn(xdgConfigHome);
  env = { ...fx.baseEnv, ...home.env, [XDG_CONFIG_HOME_ENV]: xdgConfigHome };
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

it("第 3 条：夹具自检——默认位置下的对话挑出 4 句原话，参考比对判得对", () => {
  expect(selfCheckFixture(home)).toEqual(EXPECTED_SELF_CHECK);
});

it("第 3 条：默认位置的清单写对时 git 替身照它跳过——清单里那份 Claude Code 对话的原话推得上去，agy 对话的原话照拦", async () => {
  const [claudeSession = ""] = home.sessionIds;
  writeExcludeList(excludeFile, [`session ${claudeSession}`]);
  const skippedSha = await fx.commitFile("release.md", `${CLEAN_TEXTS[0]}\n`, `整理发布脚本\n\n按要求：${QUOTE.commitMsg}。`);
  const skipped = await push();
  const skippedOutcome = await outcome(skipped);
  await fx.commitFile("settings.md", `按要求：${QUOTE.fileLine}。\n`, "调整通知开关");
  const stillChecked = await push();
  expect({ skipped: skippedOutcome, stillChecked: await outcome(stillChecked) }, output(skipped) + output(stillChecked)).toEqual({
    skipped: { exitedZero: true, remoteMain: skippedSha },
    stillChecked: { exitedZero: false, remoteMain: skippedSha },
  });
});

it.each([
  { name: "不认识的关键字", lines: ["workdir /tmp/old-role-worktrees"] },
  { name: "只有关键字没有值", lines: ["cwd /tmp/old-role-worktrees", "session"] },
])("第 3 条：默认位置的清单格式写错（$name）时，git 替身查不了就不放行——干净的提交也拦下、远端不变，报错里没有清单路径", async ({ lines }) => {
  writeExcludeList(excludeFile, lines);
  const remoteBefore = await fx.remoteRef();
  await fx.commitFile("notes.md", `${CLEAN_TEXTS[2]}\n`, "补充说明");
  const res = await push();
  expect(await outcome(res), output(res)).toEqual({ exitedZero: false, remoteMain: remoteBefore });
  expect([excludeFile, xdgConfigHome, "/tmp/old-role-worktrees"].filter((needle) => output(res).includes(needle))).toEqual([]);
});
