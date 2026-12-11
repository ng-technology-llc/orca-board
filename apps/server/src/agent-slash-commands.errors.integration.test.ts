// 验收测试：#449 第 5 条，探测出错。错误码的名字由工人定：这里只断言「不是 200、是 #449 新加的、在
// packages/contract 登记过的错误码，中英文词典里都有它的文字」（见夹具 expectNewRegisteredErrorCode）。
// 时限经配置文件注入：[agents] slash_commands_probe_timeout_seconds；默认值写在自带的 defaults.toml 里。
import { readFileSync } from "node:fs";
import { DEFAULTS_TOML_PATH } from "@orca-board/host-runtime";
import { parse as parseToml } from "smol-toml";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import type { FakeClaudeMode } from "./agent-slash-commands-fakes-test-fixture.ts";
import {
  PROBE_TIMEOUT_KEY,
  PROBE_TIMEOUT_SECTION,
  expectNewRegisteredErrorCode,
  isProcessRunning,
  onlyRun,
  withSlashEnv,
} from "./agent-slash-commands-test-fixture.ts";

const CLAUDE_HERE = { name: "claude-here", provider: "claude", dir: "alpha" } as const;
const SHORT_TIMEOUT_SECONDS = 1;

it("第 5 条：假 claude 不存在时返回新错误码，中英文词典里都有这个错误码的文字", async () => {
  await withSlashEnv({ terminals: [CLAUDE_HERE], claudeInstalled: false }, async (env) => {
    await expectNewRegisteredErrorCode(await env.slashCommands(env.agentId(CLAUDE_HERE.name)));
    expect(env.claudeRuns()).toEqual([]);
  });
});

it.each<{ readonly mode: FakeClaudeMode; readonly what: string }>([
  { mode: "exit_nonzero", what: "退出码不为 0" },
  { mode: "garbage", what: "输出读不懂（不是 JSON）" },
  { mode: "bad_commands", what: "输出读不懂（control_response 里的 commands 不是列表）" },
])("第 5 条：假 claude $what 时返回新错误码，中英文词典里都有这个错误码的文字", async ({ mode }) => {
  await withSlashEnv({ terminals: [CLAUDE_HERE], behavior: { mode } }, async (env) => {
    await expectNewRegisteredErrorCode(await env.slashCommands(env.agentId(CLAUDE_HERE.name)));
    expect(env.claudeRuns()).toHaveLength(1);
  });
});

it("第 5 条：假 claude 到时限还不回：在时限内返回新错误码，假 claude 进程被结束（时限经配置注入为 1 秒）", async () => {
  expect(isProcessRunning(process.pid), "process liveness check reports the current process as alive").toBe(true);
  await withSlashEnv({
    terminals: [CLAUDE_HERE], behavior: { mode: "hang" }, probeTimeoutSeconds: SHORT_TIMEOUT_SECONDS,
  }, async (env) => {
    const reply = await env.slashCommands(env.agentId(CLAUDE_HERE.name));
    expect(reply.elapsedMs).toBeLessThan(SHORT_TIMEOUT_SECONDS * 1_000 + 1_000);
    await expectNewRegisteredErrorCode(reply);
    const run = onlyRun(env.claudeRuns());
    await vi.waitFor(() => {
      expect(isProcessRunning(run.pid), `fake claude pid ${String(run.pid)} still running`).toBe(false);
    }, { timeout: 1_000, interval: 25 });
  });
});

it("第 5 条：探测的默认时限不超过 20 秒（自带 defaults.toml 里的 [agents] slash_commands_probe_timeout_seconds）", () => {
  const defaults = parseToml(readFileSync(DEFAULTS_TOML_PATH, "utf8"));
  const section = z.record(z.string(), z.unknown()).parse(defaults[PROBE_TIMEOUT_SECTION] ?? {});
  const seconds = z.number().positive().parse(section[PROBE_TIMEOUT_KEY]);
  expect(seconds).toBeLessThanOrEqual(20);
});
