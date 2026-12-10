// #343 验收预写，第 2 条后半（命令行，12-09 改单后的版本）：
// - `orca run` 带以前那个「没有 AI 电脑也确认在交办人账号里起」的开关报未知参数：
//   以一个肯定不存在的参数为参照，退出码、错误里的 detailKey 和 params.detail 都跟参照一样，且错误点名的参数就是这个开关；
//   写在 provider 前面、后面跟别的前置参数混在一起都一样；
// - `orca --help` 里不再有任何 front-gate 开头的命令（主干 544f227 上有 front-gate push-code、github-proxy、research-proxy 三条）；
// - `orca front-gate` 报未知命令：单敲 front-gate、带 --help、带以前的三条子命令（也带 --help），
//   都跟把 front-gate 换成一个肯定不存在的命令名得到的结果一样（退出码、错误码、detailKey，params.command 也只差这个命令名）。
// 只看命令行外面看得到的东西：真起 bin.ts 子进程，看帮助输出、错误输出和退出码。
// 每次都在临时 ORCA_HOME / HOME / 工作目录里跑，后台地址指向不监听的端口，改前跑也不会碰到本机真目录或真后台。
// 本文件是 #343 验收预写的测试文件，按第 6 条搜索测试的例外不参与搜索。
import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseJson } from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";

const BIN_PATH = resolve(dirname(fileURLToPath(import.meta.url)), "../bin.ts");
const UNREACHABLE_URL = "http://127.0.0.1:9";
const REMOVED_RUN_FLAG = "--allow-unisolated";
const REFERENCE_UNKNOWN_FLAG = "--no-such-flag-343";
const REFERENCE_UNKNOWN_COMMAND = "no-such-command-343";
const REMOVED_GROUP = "front-gate";
const REMOVED_GROUP_INVOCATIONS: ReadonlyArray<readonly string[]> = [
  [],
  ["--help"],
  ["push-code"],
  ["github-proxy"],
  ["research-proxy"],
  ["push-code", "--help"],
  ["github-proxy", "--help"],
  ["research-proxy", "--help"],
];

const CliErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    detailKey: z.string().optional(),
    params: z.record(z.string(), z.unknown()).optional(),
  }),
});

interface RunResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
});

async function runOrca(args: readonly string[]): Promise<RunResult> {
  const root = await mkdtemp(join(tmpdir(), "orca-acceptance-343-cli-"));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const cwd = join(root, "cwd");
  await mkdir(join(root, "home"), { recursive: true });
  await mkdir(join(root, "orca-home", "config"), { recursive: true });
  await mkdir(cwd, { recursive: true });
  return new Promise<RunResult>((resolvePromise, rejectPromise) => {
    const child = spawn(process.execPath, [BIN_PATH, ...args], {
      cwd,
      env: {
        PATH: process.env["PATH"],
        HOME: join(root, "home"),
        ORCA_HOME: join(root, "orca-home"),
        ORCA_URL: UNREACHABLE_URL,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.once("error", rejectPromise);
    child.once("exit", (code) => {
      resolvePromise({
        exitCode: code ?? 1,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    });
  });
}

function parseError(res: RunResult): z.infer<typeof CliErrorSchema>["error"] {
  return parseJson(res.stderr, CliErrorSchema).error;
}

const RUN_FLAG_CASES: ReadonlyArray<{ readonly name: string; readonly args: (flag: string) => readonly string[] }> = [
  { name: "写在 provider 前面", args: (flag) => ["run", flag, "agy"] },
  { name: "跟别的前置参数混在一起", args: (flag) => ["run", "--worker", flag, "--name", "w343", "claude"] },
];

for (const c of RUN_FLAG_CASES) {
  it(`criterion 2：orca run 带以前的确认开关（${c.name}）报未知参数，跟一个不存在的参数同样的错误和退出码`, async () => {
    const reference = await runOrca(c.args(REFERENCE_UNKNOWN_FLAG));
    expect(reference.exitCode).not.toBe(0);
    const referenceError = parseError(reference);
    expect(referenceError.params?.["field"]).toBe(REFERENCE_UNKNOWN_FLAG);

    const res = await runOrca(c.args(REMOVED_RUN_FLAG));
    expect(res.exitCode, `退出码为 ${String(res.exitCode)}，stderr：\n${res.stderr}`).toBe(reference.exitCode);
    const error = parseError(res);
    expect(error.code).toBe(referenceError.code);
    expect(error.detailKey).toBe(referenceError.detailKey);
    expect(error.params?.["detail"]).toBe(referenceError.params?.["detail"]);
    expect(error.params?.["field"]).toBe(REMOVED_RUN_FLAG);
  });
}

it("criterion 2：orca run --help 里不再有以前的确认开关", async () => {
  const res = await runOrca(["run", "--help"]);
  expect(res.exitCode, res.stderr).toBe(0);
  // 自检：确实拿到了 run 的选项列表。
  expect(res.stdout).toMatch(/^\s+--worker\s/mu);
  expect(res.stdout).not.toContain(REMOVED_RUN_FLAG);
});

it("criterion 2：orca --help 里不再有任何 front-gate 开头的命令", async () => {
  const res = await runOrca(["--help"]);
  expect(res.exitCode, res.stderr).toBe(0);
  const lines = res.stdout.split("\n");
  // 自检：解析方式确实能认出命令行（run 是一直都有的内置命令）。
  expect(lines.some((line) => /^\s+run\s/u.test(line)), res.stdout).toBe(true);
  const listed = lines.filter((line) => line.trim().startsWith(REMOVED_GROUP));
  expect(listed, `orca --help 仍列出 ${REMOVED_GROUP} 命令：\n${res.stdout}`).toEqual([]);
});

for (const rest of REMOVED_GROUP_INVOCATIONS) {
  const shown = [REMOVED_GROUP, ...rest].join(" ");
  it(`criterion 2：orca ${shown} 报未知命令（跟把 ${REMOVED_GROUP} 换成不存在的命令名得到的错误和退出码一样）`, async () => {
    const reference = await runOrca([REFERENCE_UNKNOWN_COMMAND, ...rest]);
    expect(reference.exitCode).not.toBe(0);
    const referenceError = parseError(reference);
    expect(referenceError.detailKey).toBeDefined();
    const referenceCommand = referenceError.params?.["command"];
    expect(typeof referenceCommand).toBe("string");

    const res = await runOrca([REMOVED_GROUP, ...rest]);
    expect(res.exitCode, `orca ${shown} 退出码为 ${String(res.exitCode)}，stdout：\n${res.stdout}\nstderr：\n${res.stderr}`).toBe(reference.exitCode);
    const error = parseError(res);
    expect(error.code).toBe(referenceError.code);
    expect(error.detailKey).toBe(referenceError.detailKey);
    expect(error.params?.["command"]).toBe(String(referenceCommand).replace(REFERENCE_UNKNOWN_COMMAND, REMOVED_GROUP));
  });
}
