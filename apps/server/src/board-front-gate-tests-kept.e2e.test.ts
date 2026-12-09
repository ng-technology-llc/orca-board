// #299 验收测试：第 4 条「拦下/放行页的现有测试全过」（守护用，现在就该过）。
// 名单取自主干 5953e1c：apps/board/src/front-gate/ 下的测试，加上整页测拦下/放行页的 apps/board/src/testing/FrontGateBoard.test.tsx。
// 用本仓库的 vitest 配置单独跑这两处，读 JSON 结果：名单上每条都还在、都通过（没删、没跳过），这两处也没有失败的。
// 放在后台这边：要起子进程，看板目录不许引 Node 内置模块；tools/ 是受保护路径，普通单的 PR 碰不得。
// 名单外的两处是测被删代码的，允许改：
// - FrontGateBoard.test.tsx 的「renders fail-closed unisolated badges in agent rows and conversation header」整条可以删；
// - front-gate-store.test.ts 第三条名字后半「and enforces fail-closed agent isolation」测的是被删的未隔离判断，可以随断言一起去掉，只认前半。
import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { parseJson } from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";

const REPO_ROOT = resolve(import.meta.dirname, "../../..");
const WORK_PREFIX = join(tmpdir(), "orca-board-299-");
const FRONT_GATE_DIR = "apps/board/src/front-gate";
const FRONT_GATE_STORE_TEST = `${FRONT_GATE_DIR}/front-gate-store.test.ts`;
const FRONT_GATE_BOARD_TEST = "apps/board/src/testing/FrontGateBoard.test.tsx";

// 主干上 apps/board/src/front-gate/ 下的测试文件。
const FRONT_GATE_TEST_FILES_ON_MAIN = [FRONT_GATE_STORE_TEST] as const;

interface KeptTest {
  readonly file: string;
  readonly title: string;
  readonly matchPrefixOnly?: true;
}

const KEPT_TESTS: readonly KeptTest[] = [
  { file: FRONT_GATE_STORE_TEST, title: "tracks blocked items, double-approval guard, and filter updates in FrontGateStore" },
  { file: FRONT_GATE_STORE_TEST, title: "applies front_gate_changed SSE events in BoardStore without advancing durable seq" },
  { file: FRONT_GATE_STORE_TEST, title: "formats all finding categories bilingually", matchPrefixOnly: true },
  {
    file: FRONT_GATE_BOARD_TEST,
    title: "omits approve buttons on secret and policy blocks, requires two-step confirmation with categories and locations, and prevents double clicks",
  },
  { file: FRONT_GATE_BOARD_TEST, title: "handles 403 board-device, 409 fingerprint mismatch, and SSE reconnect resync cleanly" },
];

const VitestJsonReportSchema = z.object({
  numFailedTests: z.number(),
  testResults: z.array(
    z.object({
      name: z.string(),
      assertionResults: z.array(z.object({ title: z.string(), status: z.string() })),
    }),
  ),
});

const workDirs: string[] = [];

afterEach(async () => {
  for (const dir of workDirs.splice(0)) {
    if (dir.startsWith(WORK_PREFIX)) await rm(dir, { recursive: true, force: true });
  }
});

function runVitest(args: readonly string[]): Promise<{ code: number; output: string }> {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("VITEST")));
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(join(REPO_ROOT, "node_modules", ".bin", "vitest"), args, {
      cwd: REPO_ROOT,
      env,
      stdio: ["ignore", "pipe", "pipe"],
    });
    const chunks: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => chunks.push(chunk));
    child.on("error", rejectRun);
    child.on("close", (code) => {
      resolveRun({ code: code ?? 1, output: Buffer.concat(chunks).toString("utf8") });
    });
  });
}

it("第 4 条（守护）：主干上 apps/board/src/front-gate/ 下的测试文件都还在", () => {
  const missing = FRONT_GATE_TEST_FILES_ON_MAIN.filter((rel) => !existsSync(join(REPO_ROOT, rel)));
  expect(missing).toEqual([]);
  expect(existsSync(join(REPO_ROOT, FRONT_GATE_BOARD_TEST))).toBe(true);
  const nowInDir = readdirSync(join(REPO_ROOT, FRONT_GATE_DIR)).filter((name) => /\.test\.tsx?$/u.test(name));
  expect(nowInDir.length).toBeGreaterThanOrEqual(FRONT_GATE_TEST_FILES_ON_MAIN.length);
});

it("第 4 条（守护）：拦下/放行页的现有测试单独跑一遍，名单上每条都在且通过，没有失败的", async () => {
  const work = await mkdtemp(WORK_PREFIX);
  workDirs.push(work);
  const reportPath = join(work, "front-gate-report.json");
  const result = await runVitest([
    "run",
    "--config", join(REPO_ROOT, "vitest.config.ts"),
    "--reporter=json",
    `--outputFile=${reportPath}`,
    `${FRONT_GATE_DIR}/`,
    FRONT_GATE_BOARD_TEST,
  ]);
  expect(result.code, result.output).toBe(0);
  const report = parseJson(await readFile(reportPath, "utf8"), VitestJsonReportSchema);
  expect(report.numFailedTests, result.output).toBe(0);

  const outcomes = report.testResults.flatMap((file) =>
    file.assertionResults.map((test) => ({ file: relative(REPO_ROOT, file.name), title: test.title, status: test.status })),
  );
  const notPassed = KEPT_TESTS.filter((kept) =>
    !outcomes.some((o) =>
      o.file === kept.file &&
      o.status === "passed" &&
      (kept.matchPrefixOnly === true ? o.title.startsWith(kept.title) : o.title === kept.title)),
  ).map((kept) => `${kept.file} > ${kept.title}`);
  expect(notPassed, `实际跑到的：\n${outcomes.map((o) => `${o.status} ${o.file} > ${o.title}`).join("\n")}`).toEqual([]);
});
