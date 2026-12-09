// #216 验收：打回的测试（第 7 条：跑全部测试期间，测试的进程不碰交办人那份）。按 #198 计划 v2.3 调整。
// 本机实跑时抓到：测试里 `git push`（经 PATH 找 git）跑到的是本机装的防泄露替身，替身按写死的绝对路径
// 读交办人那份数据目录下 `shims/` 里它自己的代码和账号级的私人词。v2.3 定（指向 #231，挪走替身后取消）：
// 替身只读它自己的文件和账号级文件可以，别的照样算违反，范围见 integration-helper 开头。
// 这里是静态那一半：测试进程、和测试进程起的子进程，经 PATH 找到的 git、gh 是文本脚本的话，
// 里面写到的交办人那份路径只能是允许的那几样。实跑那一半在同名的 e2e 测试里。没装替身的机器上照常过。
import { expect, it } from "vitest";
import { childProcessPath, staticViolations } from "./test-runner-isolation.owner-tools.acceptance.integration-helper.ts";

it("#216 7 测试进程经 PATH 找到的 git、gh 写到的交办人那份路径只有替身自己的文件和账号级文件", () => {
  expect(staticViolations(process.env["PATH"] ?? "")).toEqual([]);
});

it("#216 7 测试进程起的子进程经 PATH 找到的 git、gh 写到的交办人那份路径只有替身自己的文件和账号级文件", () => {
  expect(staticViolations(childProcessPath())).toEqual([]);
});
