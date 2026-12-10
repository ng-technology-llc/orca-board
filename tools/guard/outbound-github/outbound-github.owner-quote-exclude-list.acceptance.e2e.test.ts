// #371 验收预写（307-5）：第 3 条里「清单格式写错时，替身照『查不了就不放行』处理」——gh 替身这一侧。
//
// 做法照 outbound-github.owner-quote.acceptance.e2e.test.ts（#321）：起替身启动脚本（tools/check-outbound-github.ts），
// 真 gh 换成假脚本，假脚本把收到的参数逐个记进文件。只测外面看得到的：退出码、假的真 gh 有没有被调、输出里有没有清单路径。
// 替身照默认规则自己找对话和清单：HOME、XDG_DATA_HOME、XDG_CACHE_HOME、XDG_CONFIG_HOME 都指到临时目录，
// 夹具对话摆法见 tools/guard/owner-quote/owner-quote-shim-test-fixture.ts，
// 清单放在默认位置 $XDG_CONFIG_HOME/orca-board/owner-quote-exclude.txt，每行写法见 tools/guard/owner-quote/owner-quote-role-test-fixture.ts。
// 先用一份写对的清单证明替身确实读了默认位置的清单（清单里的会话跳过、别的照查），再把清单写错，干净的文字也要拦下。
// 夹具里的原话都是编的，不读本机真实对话、缓存和配置。
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { XDG_CONFIG_HOME_ENV } from "@orca-board/host-runtime";
import { afterEach, beforeEach, expect, it } from "vitest";
import { spawnCommand, writeExecutableScript } from "../../testing/fixtures/guard-runner.ts";
import { defaultExcludeFileIn, writeExcludeList } from "../owner-quote/owner-quote-role-test-fixture.ts";
import {
  CLEAN_TEXTS,
  EXPECTED_SELF_CHECK,
  QUOTE,
  plantOwnerQuoteHome,
  selfCheckFixture,
  type OwnerQuoteHome,
} from "../owner-quote/owner-quote-shim-test-fixture.ts";
import { OUTBOUND_GH_SCRIPT, createOutboundGhFixture, type OutboundGhFixture } from "./outbound-gh-test-fixture.ts";

let fx: OutboundGhFixture;
let home: OwnerQuoteHome;
let shimBin: string;
let realGhPath: string;
let recordFile: string;
let xdgConfigHome: string;
let excludeFile: string;

beforeEach(async () => {
  fx = await createOutboundGhFixture();
  home = plantOwnerQuoteHome({ tempDir: fx.tempDir, homeDir: fx.fakeHomeDir });
  xdgConfigHome = join(fx.tempDir, "xdg-config");
  excludeFile = defaultExcludeFileIn(xdgConfigHome);
  const shimDir = join(fx.tempDir, "shim-bin");
  const realDir = join(fx.tempDir, "real-bin");
  recordFile = join(fx.tempDir, "real-gh-calls.log");
  await mkdir(shimDir);
  await mkdir(realDir);
  await mkdir(xdgConfigHome);
  await writeFile(recordFile, "", "utf8");
  shimBin = join(shimDir, "gh");
  await writeExecutableScript(
    shimBin,
    `#!/usr/bin/env bash\nexec env ORCA_BOARD_GH_SHIM="$0" "${process.execPath}" "${OUTBOUND_GH_SCRIPT}" "$@"\n`,
  );
  realGhPath = join(realDir, "gh");
  await writeExecutableScript(realGhPath, `#!/usr/bin/env bash\nprintf '%s\\n' "$*" >> "${recordFile}"\nexit 0\n`);
});

afterEach(async () => {
  await fx.cleanup();
});

type GhResult = Awaited<ReturnType<typeof spawnCommand>>;

function runShim(args: readonly string[]): Promise<GhResult> {
  return spawnCommand({
    bin: shimBin,
    args,
    cwd: fx.tempDir,
    env: {
      PATH: [join(fx.tempDir, "shim-bin"), join(fx.tempDir, "real-bin"), fx.toolBinDir].join(delimiter),
      ...home.env,
      [XDG_CONFIG_HOME_ENV]: xdgConfigHome,
      ORCA_BOARD_REAL_GH: realGhPath,
      ORCA_BOARD_GITLEAKS_BIN: fx.gitleaksPath,
      ORCA_BOARD_PRIVATE_GITLEAKS: fx.fakePrivateConfigPath,
    },
  });
}

/** 一次调用外面看得到的结果：退出码是不是 0、这次有没有交给真 gh。 */
async function outcome(res: GhResult, callsBefore: number): Promise<{ readonly exitedZero: boolean; readonly passedToRealGh: boolean }> {
  const calls = (await readFile(recordFile, "utf8")).split("\n").filter((line) => line.length > 0).length;
  return { exitedZero: res.code === 0, passedToRealGh: calls > callsBefore };
}

const PASSED = { exitedZero: true, passedToRealGh: true } as const;
const BLOCKED = { exitedZero: false, passedToRealGh: false } as const;

function output(res: GhResult): string {
  return `${res.stderr}\n${res.stdout}`;
}

it("第 3 条：夹具自检——默认位置下的对话挑出 4 句原话，参考比对判得对", () => {
  expect(selfCheckFixture(home)).toEqual(EXPECTED_SELF_CHECK);
});

it("第 3 条：默认位置的清单写对时 gh 替身照它跳过——清单里那份 Claude Code 对话的原话放行，agy 对话的原话照拦", async () => {
  const [claudeSession = ""] = home.sessionIds;
  writeExcludeList(excludeFile, [`session ${claudeSession}`]);
  const skipped = await runShim(["issue", "comment", "7", "--body", `复述一下：${QUOTE.commitMsg}`]);
  const skippedOutcome = await outcome(skipped, 0);
  const stillChecked = await runShim(["issue", "comment", "7", "--body", `复述一下：${QUOTE.fileLine}`]);
  expect({ skipped: skippedOutcome, stillChecked: await outcome(stillChecked, 1) }, output(skipped) + output(stillChecked)).toEqual({
    skipped: PASSED,
    stillChecked: BLOCKED,
  });
});

it.each([
  { name: "不认识的关键字", lines: ["workdir /tmp/old-role-worktrees"] },
  { name: "只有关键字没有值", lines: ["cwd /tmp/old-role-worktrees", "session"] },
])("第 3 条：默认位置的清单格式写错（$name）时，gh 替身查不了就不放行——干净的文字也拦下、不交给真 gh，报错里没有清单路径", async ({ lines }) => {
  writeExcludeList(excludeFile, lines);
  const res = await runShim(["issue", "comment", "8", "--body", CLEAN_TEXTS[0]]);
  expect(await outcome(res, 0), output(res)).toEqual(BLOCKED);
  expect([excludeFile, xdgConfigHome, "/tmp/old-role-worktrees"].filter((needle) => output(res).includes(needle))).toEqual([]);
});
