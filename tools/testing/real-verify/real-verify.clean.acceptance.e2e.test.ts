// #215 验收测试（真进程）：--clean（3）。卸掉这份装的服务、删掉这份目录，只删 orca-board-verify/ 下面的东西；
// 名字不合规或者想删 orca-board-verify/ 以外的东西，拒绝。
// 安全：沙箱同 real-verify.acceptance.e2e.test.ts（临时 HOME/XDG、假服务管理器、连不上真的服务管理器、安全带）；
// 「外面的东西」都是本测试在 mkdtemp 建的临时目录里自己摆的。
import { mkdir, readFile, readdir, symlink, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  createSandbox,
  exists,
  listDir,
  managerCalls,
  recordMark,
  recordsSince,
  runEntry,
  type Sandbox,
} from "./real-verify.acceptance.e2e-helper.ts";

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  for (const fn of cleanups.splice(0).reverse()) await fn();
});

async function sandbox(): Promise<Sandbox> {
  const sb = await createSandbox();
  cleanups.push(sb.cleanup);
  return sb;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

async function plant(dir: string, files: Readonly<Record<string, string>>): Promise<void> {
  for (const [rel, text] of Object.entries(files)) {
    await mkdir(resolve(dir, rel, ".."), { recursive: true });
    await writeFile(join(dir, rel), text, "utf8");
  }
}

/** Every file under `dir` with its content, so "nothing outside was deleted" is one comparison. */
async function snapshot(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const full = join(entry.parentPath, entry.name);
    out[full.slice(dir.length + 1)] = await readFile(full, "utf8");
  }
  return out;
}

const INSTALL = ["service", "install", "--timeout-ms", "500"];
const IS_DARWIN = process.platform === "darwin";
const SERVICE_FILE_RE = IS_DARWIN ? /^io\.orca-board\.s-[0-9a-f]{8}\.plist$/u : /^orca-board-[0-9a-f]{8}\.service$/u;

function expectCleanServiceManagerCalls(calls: readonly string[], serviceFile: string): void {
  if (IS_DARWIN) {
    const label = serviceFile.replace(/\.plist$/u, "");
    const bootoutAt = calls.findIndex((call) => /^launchctl bootout \S+\//u.test(call) && call.includes(`/${label}`));
    expect(bootoutAt, `没收到 launchctl bootout：\n${calls.join("\n")}`).toBeGreaterThanOrEqual(0);
    expect(calls.filter((call) => call.includes("io.orca-board.server"))).toEqual([]);
    return;
  }
  const disableAt = calls.findIndex((call) => /^systemctl .*\bdisable\b/u.test(call) && call.includes(serviceFile));
  expect(disableAt, `没收到停用：\n${calls.join("\n")}`).toBeGreaterThanOrEqual(0);
  expect(calls.slice(disableAt).some((call) => /^systemctl .*\bdaemon-reload\b/u.test(call)), `停用后没让 systemd 重新加载：\n${calls.join("\n")}`).toBe(true);
  expect(calls.filter((call) => call.includes("orca-board.service"))).toEqual([]);
}

it("#215 3 --clean：假服务管理器收到这份服务的停用和卸载，这份目录删掉，orca-board-verify/ 下别的实例不动", async () => {
  const sb = await sandbox();
  const keep = join(sb.verifyRoot, "keep-me");
  await plant(keep, { "keep.txt": "keep" });
  const dir = join(sb.verifyRoot, "clean-me");
  const install = await runEntry(sb, ["--instance", "clean-me", ...INSTALL]);
  const serviceFile = (await listDir(sb.serviceDir)).find((name) => SERVICE_FILE_RE.test(name)) ?? "";
  expect(serviceFile, `装服务这一步没装上：\n${install.stdout}\n${install.stderr}`).toMatch(SERVICE_FILE_RE);
  if (IS_DARWIN) await plant(dir, { "state/instance.txt": "instance-data" });
  expect(await exists(dir)).toBe(true);

  const callMark = (await managerCalls(sb)).length;
  const mark = await recordMark(sb);
  const run = await runEntry(sb, ["--instance", "clean-me", "--clean"]);
  expect(run.code, `${run.stdout}\n${run.stderr}`).toBe(0);
  expectCleanServiceManagerCalls((await managerCalls(sb)).slice(callMark), serviceFile);
  expect(await listDir(sb.serviceDir)).toEqual([]);
  expect(await exists(dir)).toBe(false);
  expect(await snapshot(keep)).toEqual({ "keep.txt": "keep" });
  expect((await recordsSince(sb, mark)).violations).toEqual([]);
});

it.each(["../outside", "Bad"])("#215 3 名字不合规（--instance %s）：--clean 拒绝，不调假 systemctl，什么都不删", async (name) => {
  const sb = await sandbox();
  const target = resolve(sb.verifyRoot, name);
  await plant(target, { "keep.txt": "keep", "state/keep.env": "KEEP=1" });
  const run = await runEntry(sb, ["--instance", name, "--clean"]);
  expect({
    timedOut: run.timedOut,
    exitedNonZero: run.code !== null && run.code !== 0,
    saysWhy: new RegExp(`--instance|${escapeRegExp(name)}`, "u").test(run.stderr),
    serviceManagerCalls: await managerCalls(sb),
    left: await snapshot(target),
  }, `${run.stdout}\n${run.stderr}`).toEqual({
    timedOut: false,
    exitedNonZero: true,
    saysWhy: true,
    serviceManagerCalls: [],
    left: { "keep.txt": "keep", "state/keep.env": "KEEP=1" },
  });
});

it("#215 3 想删 orca-board-verify/ 以外的东西（这份目录是指向外面的符号链接）：--clean 拒绝，不调假 systemctl，外面的东西一样不少", async () => {
  const sb = await sandbox();
  const outside = join(sb.root, "outside-target");
  const files = { "data/keep.txt": "keep", "state/keep.env": "KEEP=1", "config/config.toml": "[server]\n" };
  await plant(outside, files);
  await mkdir(sb.verifyRoot, { recursive: true });
  await symlink(outside, join(sb.verifyRoot, "linked"), "dir");
  const run = await runEntry(sb, ["--instance", "linked", "--clean"]);
  expect({
    timedOut: run.timedOut,
    exitedNonZero: run.code !== null && run.code !== 0,
    saysWhy: /linked|outside-target|orca-board-verify|symlink|symbolic link/iu.test(run.stderr),
    serviceManagerCalls: await managerCalls(sb),
    left: await snapshot(outside),
  }, `${run.stdout}\n${run.stderr}`).toEqual({
    timedOut: false,
    exitedNonZero: true,
    saysWhy: true,
    serviceManagerCalls: [],
    left: files,
  });
});
