// 验收测试：#449 第 2 条，斜杠命令清单的缓存。按（机器，工作目录）缓存 10 分钟；同时来的请求只起一次探测；
// refresh=true 才重问。「10 分钟」用后台已有的可注入时钟（startServer 的 now）拨，不真等。
// 只数假 claude 被起了几次、在哪个工作目录起的（见夹具），不管后台内部怎么缓存。
import { expect, it } from "vitest";
import {
  PROBE_COMMANDS,
  commandFields,
  okReply,
  withSlashEnv,
} from "./agent-slash-commands-test-fixture.ts";

it("第 2 条：10 分钟内对同一个 AI 连问两次，假 claude 只跑一次；带 refresh=true 再跑一次；过了 10 分钟再问才重跑", async () => {
  await withSlashEnv({ terminals: [{ name: "claude-a", provider: "claude", dir: "alpha" }] }, async (env) => {
    const agentId = env.agentId("claude-a");
    const first = okReply(await env.slashCommands(agentId));
    expect(env.claudeRuns()).toHaveLength(1);

    env.advanceClockMinutes(9);
    const second = okReply(await env.slashCommands(agentId));
    expect(env.claudeRuns()).toHaveLength(1);
    expect(commandFields(second.commands)).toEqual(commandFields(first.commands));

    okReply(await env.slashCommands(agentId, { refresh: true }));
    expect(env.claudeRuns()).toHaveLength(2);

    env.advanceClockMinutes(11);
    okReply(await env.slashCommands(agentId));
    expect(env.claudeRuns()).toHaveLength(3);
  });
});

it("第 2 条：同时发几个请求也只跑一次", async () => {
  await withSlashEnv({
    terminals: [{ name: "claude-a", provider: "claude", dir: "alpha" }],
    behavior: { mode: "answer", delayMs: 600, commands: PROBE_COMMANDS },
  }, async (env) => {
    const agentId = env.agentId("claude-a");
    const replies = await Promise.all([1, 2, 3, 4].map(() => env.slashCommands(agentId)));
    for (const reply of replies) {
      expect(commandFields(okReply(reply).commands)).toEqual(commandFields(PROBE_COMMANDS));
    }
    expect(env.claudeRuns()).toHaveLength(1);
  });
});

it("第 2 条：同一台机器上另一个工作目录不同的 AI 单独跑（各在自己的工作目录跑一次，之后各用各的缓存）", async () => {
  await withSlashEnv({
    terminals: [
      { name: "claude-a", provider: "claude", dir: "alpha" },
      { name: "claude-b", provider: "claude", dir: "beta" },
    ],
  }, async (env) => {
    okReply(await env.slashCommands(env.agentId("claude-a")));
    okReply(await env.slashCommands(env.agentId("claude-b")));
    expect(env.claudeRuns().map((run) => run.cwd)).toEqual([env.dirOf("alpha"), env.dirOf("beta")]);

    okReply(await env.slashCommands(env.agentId("claude-a")));
    okReply(await env.slashCommands(env.agentId("claude-b")));
    expect(env.claudeRuns()).toHaveLength(2);
  });
});
