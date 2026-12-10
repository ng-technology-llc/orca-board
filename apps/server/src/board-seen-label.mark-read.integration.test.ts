import { expect, it, vi } from "vitest";
import { REMOTE_MACHINE_NAME, diagnosticEvents, listStatuses, markRead, waitForStatuses, withSeenEnv } from "./board-seen-label-test-fixture.ts";

// #385 写：交办人在看板上看过（`agents.markRead`），后台经 herdr-core 给终端写 `herdr.seen=<当时的 turn>`，只往大里写。

const SEEN = "herdr.seen";
const WAIT = { timeout: 2_000, interval: 20 } as const;

it("#385 标准 4：看板看过写 herdr.seen=当时的 turn；没有标签时写上、比它小时改大、比它大时不改小", async () => {
  const specs = [
    { address: "t1", turn: 5 },
    { address: "t2", turn: 5, labels: { [SEEN]: "3" } },
    { address: "t3", turn: 5, labels: { [SEEN]: "7" } },
  ];
  await withSeenEnv(specs, { withRemote: false }, async (env) => {
    const server = await env.boot();
    await waitForStatuses(server, { "m1:t1": "new_reply", "m1:t2": "new_reply" });

    // t3 先看；t1、t2 的标签写到了，说明排在前面的 t3 那次也已处理完。
    expect(await markRead(server, "m1:t3", 5)).toMatchObject({ status: 200 });
    expect(await markRead(server, "m1:t1", 5)).toMatchObject({ status: 200 });
    expect(await markRead(server, "m1:t2", 5)).toMatchObject({ status: 200 });
    await vi.waitFor(() => {
      expect(env.core.labelsOf("t1")[SEEN]).toBe("5");
      expect(env.core.labelsOf("t2")[SEEN]).toBe("5");
    }, WAIT);
    expect(env.core.labelsOf("t3")[SEEN]).toBe("7");
    expect((await listStatuses(server)).get("m1:t3")).toBe("idle");
  });
});

it("#385 标准 5：机器 m2 上的 AI 看过后，标签写到 herdr-core 里带那台机器前缀的地址上，不写到本机同号终端", async () => {
  const remote = `${REMOTE_MACHINE_NAME}/t1`;
  await withSeenEnv([{ address: "t1", turn: 5 }, { address: remote, turn: 5 }], { withRemote: true }, async (env) => {
    const server = await env.boot();
    await waitForStatuses(server, { "m1:t1": "new_reply", "m2:t1": "new_reply" });

    expect(await markRead(server, "m2:t1", 5)).toMatchObject({ status: 200 });
    await vi.waitFor(() => { expect(env.core.labelsOf(remote)[SEEN]).toBe("5"); }, WAIT);
    expect(env.core.labelsOf("t1")).not.toHaveProperty(SEEN);
    expect(env.core.labelCalls.map((call) => call.terminal)).not.toContain("t1");
  });
});

it("#385 标准 6：herdr-core 写标签报错时 agents.markRead 照样成功、变 idle，诊断日志里有一条写标签失败", async () => {
  await withSeenEnv([{ address: "t1", turn: 5 }], { withRemote: false }, async (env) => {
    const server = await env.boot();
    await waitForStatuses(server, { "m1:t1": "new_reply" });
    env.core.failLabelWrites = true;
    const logged = diagnosticEvents(server).length;

    expect(await markRead(server, "m1:t1", 5)).toMatchObject({ status: 200, body: { agentId: "m1:t1", status: "idle" } });
    await waitForStatuses(server, { "m1:t1": "idle" });
    await vi.waitFor(() => { expect(env.core.labelCalls.map((call) => call.terminal)).toContain("t1"); }, WAIT);
    // 只认「写标签失败」这件事：失败之后新记的诊断日志里，有一条事件名说的是标签（label / seen）。
    await vi.waitFor(() => {
      expect(diagnosticEvents(server).slice(logged).some((event) => /label|seen/iu.test(event))).toBe(true);
    }, WAIT);
  });
});
