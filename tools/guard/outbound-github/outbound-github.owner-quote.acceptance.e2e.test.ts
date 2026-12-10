// #321（307-4）验收预写：gh 替身发文字前加查交办人原话，误拦给一次性放行码。
//
// 做法照 outbound-github.no-text-writes.acceptance.e2e.test.ts：起替身启动脚本（tools/check-outbound-github.ts），
// 真 gh 换成假脚本，假脚本把收到的参数逐个记进文件。只测外面看得到的：退出码、假的真 gh 有没有被调、收到的参数、放行码。
// 替身照 #320 的默认规则自己找对话：测试把 HOME、XDG_DATA_HOME、XDG_CACHE_HOME 都指到临时目录，
// 夹具对话摆在这些默认位置下（摆法见 tools/guard/owner-quote/owner-quote-shim-test-fixture.ts），不传任何额外参数。
//
// 工人要照着提供的：
//   - 因原话拦下时，输出里打印一处 `ORCA_BOARD_OWNER_QUOTE_PASS=<放行码>`（等号后可加引号；码只含字母、数字、`-`、`_`），
//     同时查到密钥或私人词时也照样打印；
//   - 带着放行码再发 = 同一条 gh 命令、同样的文字，环境变量 ORCA_BOARD_OWNER_QUOTE_PASS 设成那个码。
//
// 第 7 条（真实耗时）由负责人量，第 8 条（文档）、第 9 条（check 和 CI）判单时看，不写成测试；
// 第 6 条另需现有替身测试照过（判单时跑），这里补测「开着原话检查时密钥、私人词照拦」。
// 夹具里的原话、假密钥、私人词都是编的，不读本机真实对话和缓存。
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { buildFakeGitHubToken, spawnCommand, writeExecutableScript } from "../../testing/fixtures/guard-runner.ts";
import {
  CLEAN_TEXTS,
  DECOY_QUOTE,
  EXPECTED_SELF_CHECK,
  PASS_ENV,
  QUOTE,
  plantOwnerQuoteHome,
  readPassCode,
  selfCheckFixture,
  type OwnerQuoteHome,
} from "../owner-quote/owner-quote-shim-test-fixture.ts";
import { listCacheFiles } from "../owner-quote/owner-quote-test-fixture.ts";
import { OUTBOUND_GH_SCRIPT, createOutboundGhFixture, type OutboundGhFixture } from "./outbound-gh-test-fixture.ts";

// 假的真 gh 按行记参数，所以命令行参数里不放换行。
const ARG_SEP = "\u001f";

let fx: OutboundGhFixture;
let home: OwnerQuoteHome;
let shimBin: string;
let realGhPath: string;
let recordFile: string;

beforeEach(async () => {
  fx = await createOutboundGhFixture();
  home = plantOwnerQuoteHome({ tempDir: fx.tempDir, homeDir: fx.fakeHomeDir });
  const shimDir = join(fx.tempDir, "shim-bin");
  const realDir = join(fx.tempDir, "real-bin");
  recordFile = join(fx.tempDir, "real-gh-calls.log");
  await mkdir(shimDir);
  await mkdir(realDir);
  await writeFile(recordFile, "", "utf8");
  shimBin = join(shimDir, "gh");
  await writeExecutableScript(
    shimBin,
    `#!/usr/bin/env bash\nexec env ORCA_BOARD_GH_SHIM="$0" "${process.execPath}" "${OUTBOUND_GH_SCRIPT}" "$@"\n`,
  );
  realGhPath = join(realDir, "gh");
  await writeExecutableScript(
    realGhPath,
    [
      "#!/usr/bin/env bash",
      `{ first=1; for a in "$@"; do if [ "$first" = 1 ]; then first=0; else printf '\\037'; fi; printf '%s' "$a"; done; printf '\\n'; } >> "${recordFile}"`,
      "exit 0",
      "",
    ].join("\n"),
  );
});

afterEach(async () => {
  await fx.cleanup();
});

type GhResult = Awaited<ReturnType<typeof spawnCommand>>;

function runShim(args: readonly string[], passCode?: string): Promise<GhResult> {
  const env: Record<string, string | undefined> = {
    PATH: [join(fx.tempDir, "shim-bin"), join(fx.tempDir, "real-bin"), fx.toolBinDir].join(delimiter),
    ...home.env,
    ORCA_BOARD_REAL_GH: realGhPath,
    ORCA_BOARD_GITLEAKS_BIN: fx.gitleaksPath,
    ORCA_BOARD_PRIVATE_GITLEAKS: fx.fakePrivateConfigPath,
    ...(passCode === undefined ? {} : { [PASS_ENV]: passCode }),
  };
  return spawnCommand({ bin: shimBin, args, cwd: fx.tempDir, env });
}

function output(res: GhResult): string {
  return `${res.stderr}\n${res.stdout}`;
}

async function realGhCalls(): Promise<readonly (readonly string[])[]> {
  const text = await readFile(recordFile, "utf8");
  return text
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => line.split(ARG_SEP));
}

interface Outcome {
  readonly exitCode: number | null;
  readonly realGhCalls: readonly (readonly string[])[];
}

/** 一次调用外面看得到的结果：替身退出码、到目前为止假的真 gh 收到过的全部调用。 */
async function outcome(res: GhResult): Promise<Outcome> {
  return { exitCode: res.code, realGhCalls: await realGhCalls() };
}

/** 拦下：退出码 1，真 gh 一次都没被调。 */
const BLOCKED: Outcome = { exitCode: 1, realGhCalls: [] };

/** 照常交给真 gh：退出码跟假的真 gh 一样是 0，真 gh 只被调一次、参数原样。 */
function passedThrough(args: readonly string[]): Outcome {
  return { exitCode: 0, realGhCalls: [[...args]] };
}

/** 先不带码跑一次，返回这次的结果和输出（放行码由测试从输出里取）。 */
async function firstTry(args: readonly string[]): Promise<{ readonly outcome: Outcome; readonly output: string }> {
  const res = await runShim(args);
  return { outcome: await outcome(res), output: output(res) };
}

async function bodyFile(name: string, text: string): Promise<string> {
  const filePath = join(fx.tempDir, name);
  await writeFile(filePath, text, "utf8");
  return filePath;
}

it("第 2 条：夹具自检——默认位置下的对话挑出 4 句原话、诱饵对话 2 句，参考比对判得对", () => {
  expect(selfCheckFixture(home)).toEqual(EXPECTED_SELF_CHECK);
});

it("第 2 条：gh pr create --body 夹带原话，拦下、不交给真 gh", async () => {
  const args = ["pr", "create", "--title", "调整评论排序", "--body", `按要求：${QUOTE.ghBody}。`];
  const res = await runShim(args);
  expect(await outcome(res), output(res)).toEqual(BLOCKED);
});

it("第 2 条：gh pr comment --body-file <文件> 夹带原话，拦下、不交给真 gh", async () => {
  const file = await bodyFile("comment.md", `进展说明\n\n> ${QUOTE.ghFile}\n`);
  const args = ["pr", "comment", "5", "--body-file", file];
  const res = await runShim(args);
  expect(await outcome(res), output(res)).toEqual(BLOCKED);
});

it("第 2 条：gh issue comment --body 夹带原话，拦下、不交给真 gh", async () => {
  const args = ["issue", "comment", "7", "--body", `复述一下：${QUOTE.commitMsg}`];
  const res = await runShim(args);
  expect(await outcome(res), output(res)).toEqual(BLOCKED);
});

it("第 2 条：不含原话的 gh pr create --body 照常交给真 gh", async () => {
  const args = ["pr", "create", "--title", "调整发布脚本", "--body", CLEAN_TEXTS[0]];
  const res = await runShim(args);
  expect(await outcome(res), output(res)).toEqual(passedThrough(args));
});

it("第 2 条：不含原话的 gh pr comment --body-file <文件> 照常交给真 gh", async () => {
  const file = await bodyFile("clean.md", `${CLEAN_TEXTS[1]}\n${CLEAN_TEXTS[2]}\n`);
  const args = ["pr", "comment", "5", "--body-file", file];
  const res = await runShim(args);
  expect(await outcome(res), output(res)).toEqual(passedThrough(args));
});

it("第 2 条：不含原话的 gh issue comment --body 照常交给真 gh", async () => {
  const args = ["issue", "comment", "7", "--body", CLEAN_TEXTS[2]];
  const res = await runShim(args);
  expect(await outcome(res), output(res)).toEqual(passedThrough(args));
});

it("第 3 条：被拦时打印放行码；同样的命令、同样的文字带着放行码再发一次能过", async () => {
  const args = ["pr", "create", "--title", "调整评论排序", "--body", `按要求：${QUOTE.ghBody}。`];
  const first = await firstTry(args);
  expect(first.outcome, first.output).toEqual(BLOCKED);
  const code = readPassCode(first.output);
  const res = await runShim(args, code);
  expect(await outcome(res), output(res)).toEqual(passedThrough(args));
});

it("第 3 条：改了 PR 说明的文字，再用这个码照样拦", async () => {
  const args = ["pr", "create", "--title", "调整评论排序", "--body", `按要求：${QUOTE.ghBody}。`];
  const first = await firstTry(args);
  expect(first.outcome, first.output).toEqual(BLOCKED);
  const code = readPassCode(first.output);
  const changed = ["pr", "create", "--title", "调整评论排序", "--body", `按要求：${QUOTE.ghBody}。另外补一句。`];
  const res = await runShim(changed, code);
  expect(await outcome(res), output(res)).toEqual(BLOCKED);
});

it("第 3 条：--body-file 引用的文件内容改了，再用这个码照样拦", async () => {
  const file = await bodyFile("comment.md", `进展说明\n\n> ${QUOTE.ghFile}\n`);
  const args = ["pr", "comment", "5", "--body-file", file];
  const first = await firstTry(args);
  expect(first.outcome, first.output).toEqual(BLOCKED);
  const code = readPassCode(first.output);
  await writeFile(file, `进展说明（改过）\n\n> ${QUOTE.ghFile}\n`, "utf8");
  const res = await runShim(args, code);
  expect(await outcome(res), output(res)).toEqual(BLOCKED);
});

it("第 3 条：换一个命令（同样的文字评论到另一个 PR），再用这个码照样拦", async () => {
  const file = await bodyFile("comment.md", `进展说明\n\n> ${QUOTE.ghFile}\n`);
  const first = await firstTry(["pr", "comment", "5", "--body-file", file]);
  expect(first.outcome, first.output).toEqual(BLOCKED);
  const code = readPassCode(first.output);
  const other = ["pr", "comment", "6", "--body-file", file];
  const res = await runShim(other, code);
  expect(await outcome(res), output(res)).toEqual(BLOCKED);
});

it("第 4 条：同时夹带原话和假密钥，带着放行码照样被拦，报出密钥规则", async () => {
  const args = ["issue", "comment", "7", "--body", `${QUOTE.ghBody} token=${buildFakeGitHubToken()}`];
  const first = await firstTry(args);
  expect(first.outcome, first.output).toEqual(BLOCKED);
  const code = readPassCode(first.output);
  const again = await runShim(args, code);
  expect(await outcome(again), output(again)).toEqual(BLOCKED);
  expect(output(again)).toContain("github-pat");
});

it("第 4 条：同时夹带原话和私人词，带着放行码照样被拦，报出私人词规则", async () => {
  const args = ["pr", "comment", "3", "--body", `${QUOTE.ghBody}，部署在 fake-host-alpha-88 上`];
  const first = await firstTry(args);
  expect(first.outcome, first.output).toEqual(BLOCKED);
  const code = readPassCode(first.output);
  const again = await runShim(args, code);
  expect(await outcome(again), output(again)).toEqual(BLOCKED);
  expect(output(again)).toContain("fake-private-host");
});

it("第 5 条：替身只读测试指定的临时目录——默认位置以外诱饵对话里的原话照常交给真 gh，原话库缓存落在测试的 XDG_CACHE_HOME 下", async () => {
  const args = ["issue", "comment", "9", "--body", `${DECOY_QUOTE.outsideTree}；${DECOY_QUOTE.ignoredXdgData}`];
  const res = await runShim(args);
  expect(await outcome(res), output(res)).toEqual(passedThrough(args));
  expect(listCacheFiles(home.xdgCacheHome).length, "原话库缓存应建在测试的 XDG_CACHE_HOME 下").toBeGreaterThan(0);
  expect(existsSync(join(home.homeDir, ".cache", "orca-board")), "设了 XDG_CACHE_HOME 就不该往 $HOME/.cache 写").toBe(false);
});

it("第 6 条：开着原话检查（有夹具对话）时，不含原话的假密钥、私人词照拦", async () => {
  const secretArgs = ["pr", "comment", "2", "--body", `token=${buildFakeGitHubToken()}`];
  const secret = await runShim(secretArgs);
  expect(await outcome(secret), output(secret)).toEqual(BLOCKED);
  expect(output(secret)).toContain("github-pat");

  const privArgs = ["issue", "comment", "2", "--body", "部署在 fake-host-alpha-88 上"];
  const priv = await runShim(privArgs);
  expect(await outcome(priv), output(priv)).toEqual(BLOCKED);
  expect(output(priv)).toContain("fake-private-host");
});
