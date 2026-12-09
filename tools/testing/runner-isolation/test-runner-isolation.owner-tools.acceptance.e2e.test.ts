// #216 验收：打回的测试（第 7 条），实跑那一半，按 #198 计划 v2.3。
// 本机有能用的 strace 时，经 PATH（测试进程的、和测试进程起的子进程的）跑 git（建库、提交、推到临时的裸库）
// 和 gh --version，跟踪它们和所有子孙进程按文件名做的系统调用：碰到交办人那份的，只准是防泄露替身只读
// 它自己装在 shims/ 下的文件和账号级文件（私人词、release-keys/）；读写别的、写任何东西都算违反。
// 推送只推到临时目录里的裸库，不连网。没有 strace（比如 macOS）或用不了 ptrace 时只做静态那一半
// （同名 integration 测试）；没装替身的机器上照常过。
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  childProcessPath,
  traceToolRuns,
  usableStrace,
} from "./test-runner-isolation.owner-tools.acceptance.integration-helper.ts";

it("#216 7 实跑经 PATH 找到的 git（含 push）、gh：碰交办人那份的只有替身只读自己的文件和账号级文件", () => {
  const paths = [...new Set([process.env["PATH"] ?? "", childProcessPath()])];
  const strace = usableStrace(paths[0] ?? "");
  if (strace === null) return; // 没有能用的 strace：只做静态那一半。
  const scratchRoot = mkdtempSync(join(tmpdir(), "orca-216-owner-tools-"));
  try {
    const runs = paths.map((pathValue) => traceToolRuns(strace, pathValue, scratchRoot));
    expect(runs.flatMap((r) => r.failures)).toEqual([]);
    expect(runs.flatMap((r) => r.violations)).toEqual([]);
  } finally {
    rmSync(scratchRoot, { recursive: true, force: true });
  }
});
