// 验收测试：#449 第 3 条，别的机器（box2）上的 Claude AI。
// 假 herdr-core 的 machine.exec 记下每次调用（on、argv、cwd、stdin），并真的在本机起程序，好让假 claude 记下自己
// 收到了什么；box2 连不上时 machine.list 报 unreachable、machine.exec 报错。见夹具。
import { expect, it } from "vitest";
import { z } from "zod";
import {
  BOX2,
  PROBE_ARGS,
  PROBE_COMMANDS,
  commandFields,
  expectFetchedAtIsTime,
  expectOnlyInitializeOnStdin,
  okReply,
  onlyRun,
  startsClaude,
  withSlashEnv,
} from "./agent-slash-commands-test-fixture.ts";

const CLAUDE_ON_BOX2 = { name: "claude-box2", provider: "claude", dir: "remote-alpha", machine: BOX2 } as const;

it("第 3 条：别的机器上的 AI：探测经 herdr-core 的 exec 在那台机器上、用那个 AI 的工作目录跑，返回格式跟第 1 条一样", async () => {
  await withSlashEnv({ terminals: [CLAUDE_ON_BOX2] }, async (env) => {
    const reply = okReply(await env.slashCommands(env.agentId(CLAUDE_ON_BOX2.name)));
    expect(reply.supported).toBe(true);
    expect(commandFields(reply.commands)).toEqual(commandFields(PROBE_COMMANDS));
    expectFetchedAtIsTime(reply);

    const probeCalls = env.execCalls().filter(startsClaude);
    expect(probeCalls.length).toBeGreaterThan(0);
    expect(new Set(probeCalls.map((call) => call.on))).toEqual(new Set([BOX2]));
    const run = onlyRun(env.claudeRuns());
    expect(run.argv).toEqual(PROBE_ARGS);
    expect(run.cwd).toBe(env.dirOf(CLAUDE_ON_BOX2.dir));
    expectOnlyInitializeOnStdin(run);
  });
});

it("第 3 条：那台机器连不上时返回 MACHINE_UNREACHABLE", async () => {
  await withSlashEnv({ terminals: [CLAUDE_ON_BOX2], box2State: "unreachable" }, async (env) => {
    const reply = await env.slashCommands(env.agentId(CLAUDE_ON_BOX2.name));
    expect(reply.status).not.toBe(200);
    expect(z.object({ code: z.string() }).parse(reply.body).code).toBe("MACHINE_UNREACHABLE");
    expect(env.claudeRuns()).toEqual([]);
  });
});
