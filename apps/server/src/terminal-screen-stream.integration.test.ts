// 验收测试：#327（#313 第 2 步之一）终端画面流 terminals.watchScreen。
// 只测外面看得到的行为：经 HTTP 收到的 SSE 事件，和照协议造的假 herdr-core 收到的帧。
// 每个用例名标明对应小单验收标准第几条。
import { AgentIdSchema, LOCAL_MACHINE_CODE, RemoteRepoProjectIdSchema } from "@orca-board/contract";
import { expect, it } from "vitest";
import type { FakeHerdrCore } from "./terminal-screen-stream-core-test-fixture.ts";
import { ScreenStreamClient, ownerHeaders, screenStreamPath, waitUntil, withScreenStreamEnv } from "./terminal-screen-stream-test-fixture.ts";

const TERMINAL = { address: "t3", name: "screen-113x37", cols: 113, rows: 37 } as const;
const TERMINAL_ID = "m1:t3";

// 16 色（前景、亮色、背景）、256 色、真彩（前景、背景）、粗体、反显，外加中文；故意在转义序列中间切成两段写出。
const COLOR_LINE =
  "\x1b[31m16色红\x1b[0m \x1b[92m亮绿\x1b[0m \x1b[44m蓝底\x1b[0m \x1b[38;5;196m256色\x1b[0m \x1b[48;5;21m256底\x1b[0m " +
  "\x1b[38;2;255;80;80m真彩\x1b[0m \x1b[48;2;90;170;255m真彩底\x1b[0m \x1b[1m粗体\x1b[0m \x1b[7m反显\x1b[0m " +
  "\x1b[1;7;38;2;0;200;0m粗体真彩反显\x1b[0m vt327-color-marker\r\n";

async function subscribed(env: { readonly core: FakeHerdrCore; readonly server: { readonly baseUrl: string; readonly ownerToken: string } }): Promise<ScreenStreamClient> {
  const client = new ScreenStreamClient(env.server.baseUrl, env.server.ownerToken, TERMINAL_ID);
  await client.waitForEvent("init", 2000);
  await waitUntil(env.core, () => env.core.attaches(TERMINAL.address).some((a) => a.closedBy === null), 2000, "an open attach");
  return client;
}

it("第 1 条：只给交办人：交办人能订阅，AI 的角色凭证和单干 AI 凭证一律 403", async () => {
  await withScreenStreamEnv([TERMINAL], async ({ core, server }) => {
    const roleToken = server.authService.issueCredential({
      kind: "role", role: "liaison", machineCode: LOCAL_MACHINE_CODE, projectId: RemoteRepoProjectIdSchema.parse("repo:0123456789abcdef01234567"), workGroupId: null, issueNumber: null,
    }).token;
    const agentToken = server.authService.issueCredential({ kind: "standalone_agent", machineCode: LOCAL_MACHINE_CODE, agentId: AgentIdSchema.parse(TERMINAL_ID) }).token;
    for (const token of [roleToken, agentToken]) {
      const res = await fetch(`${server.baseUrl}${screenStreamPath(TERMINAL_ID)}`, { headers: ownerHeaders(token) });
      expect(res.status).toBe(403);
      await res.body?.cancel();
    }

    const owner = await subscribed({ core, server });
    expect(owner.status).toBe(200);
    expect(owner.contentType).toContain("text/event-stream");
    owner.close();
  });
});

it("第 2 条：订阅一个 113×37 的终端，第一条事件是 init，cols、rows 等于 herdr-core 记录的尺寸", async () => {
  await withScreenStreamEnv([TERMINAL], async ({ core, server }) => {
    expect(core.size(TERMINAL.address)).toEqual({ cols: 113, rows: 37 });
    const client = new ScreenStreamClient(server.baseUrl, server.ownerToken, TERMINAL_ID);
    await client.waitFor(() => client.events.length > 0, 2000, "first event");
    expect(client.status).toBe(200);
    expect(client.events[0]?.name).toBe("init");
    expect(client.events[0]?.payload).toMatchObject({ cols: 113, rows: 37 });
    client.close();
  });
});

it("第 3 条：订阅中终端打出一行带颜色的字，1 秒内 output 解码后含这行字和原样的颜色转义", async () => {
  await withScreenStreamEnv([TERMINAL], async ({ core, server }) => {
    const client = await subscribed({ core, server });
    const from = client.events.length;
    const expected = Buffer.from(COLOR_LINE, "utf8");
    const splitAt = COLOR_LINE.indexOf("[38;5;196m") + 4;
    const startedAt = performance.now();
    core.write(TERMINAL.address, COLOR_LINE.slice(0, splitAt));
    core.write(TERMINAL.address, COLOR_LINE.slice(splitAt));
    const arrivedAt = await client.waitFor(() => client.outputSince(from).includes(expected), 1000, "colored line in output");
    expect(arrivedAt - startedAt).toBeLessThan(1000);
    client.close();
  });
});

it("第 4 条：订阅前、订阅中、断开后，herdr-core 查到的终端列×行都不变", async () => {
  await withScreenStreamEnv([TERMINAL], async ({ core, server }) => {
    expect(core.size(TERMINAL.address)).toEqual({ cols: 113, rows: 37 });

    const client = await subscribed({ core, server });
    const from = client.events.length;
    core.write(TERMINAL.address, "size-check-line\r\n");
    await client.waitFor(() => client.outputSince(from).includes("size-check-line"), 1000, "output while subscribed");
    expect(core.size(TERMINAL.address)).toEqual({ cols: 113, rows: 37 });

    // 断开后等后台收尾（关 attach）；关不关归第 6 条管，这里最多等 1.5 秒就查尺寸。
    client.close();
    const settleBy = performance.now() + 1500;
    await waitUntil(core, () => core.attaches(TERMINAL.address).every((a) => a.closedBy !== null) || performance.now() >= settleBy, 2000, "settle after disconnect");
    expect(core.size(TERMINAL.address)).toEqual({ cols: 113, rows: 37 });
  });
});

it("第 5 条：herdr-core 那边改了终端尺寸，1 秒内流里出现数值对得上的 resize", async () => {
  await withScreenStreamEnv([TERMINAL], async ({ core, server }) => {
    const client = await subscribed({ core, server });
    const from = client.events.length;
    const startedAt = performance.now();
    core.resize(TERMINAL.address, 140, 45);
    const matches = (): boolean =>
      client.events.slice(from).some((e) => e.name === "resize" && e.payload["cols"] === 140 && e.payload["rows"] === 45);
    const arrivedAt = await client.waitFor(matches, 1000, "resize 140x45");
    expect(arrivedAt - startedAt).toBeLessThan(1000);
    expect(core.size(TERMINAL.address)).toEqual({ cols: 140, rows: 45 });
    client.close();
  });
});

it("第 6 条：订阅方断开后，后台关掉对这个终端的 attach（herdr-core 收到 CLOSE 帧或那条连接被关），之后不再收它的字节", async () => {
  await withScreenStreamEnv([TERMINAL], async ({ core, server }) => {
    const client = await subscribed({ core, server });
    client.close();
    await waitUntil(core, () => core.attaches(TERMINAL.address).every((a) => a.closedBy === "client" || a.closedBy === "connection"), 2000, "attach closed by the backend");

    const sentBefore = core.attaches(TERMINAL.address).reduce((sum, a) => sum + a.dataSent, 0);
    core.write(TERMINAL.address, "after-disconnect\r\n");
    expect(core.attaches(TERMINAL.address).reduce((sum, a) => sum + a.dataSent, 0)).toBe(sentBefore);
  });
});

it("第 8 条：订阅不存在的终端得到 TERMINAL_NOT_FOUND", async () => {
  await withScreenStreamEnv([TERMINAL], async ({ server }) => {
    const client = new ScreenStreamClient(server.baseUrl, server.ownerToken, "m1:t404");
    await client.waitFor(() => client.errorCode() !== null || client.ended, 2000, "error or end");
    expect(client.errorCode()).toBe("TERMINAL_NOT_FOUND");
    expect(client.events.some((e) => e.name === "init" || e.name === "output")).toBe(false);
    client.close();
  });
});

it("第 8 条：订阅中终端结束，收到 end（带 reason）后流关掉", async () => {
  await withScreenStreamEnv([TERMINAL], async ({ core, server }) => {
    const client = await subscribed({ core, server });
    core.exit(TERMINAL.address, 0);
    const end = await client.waitForEvent("end", 2000);
    expect(end.payload["reason"]).toBeDefined();
    expect(end.payload["reason"]).not.toBeNull();
    await client.waitFor(() => client.ended, 2000, "stream closed after end");
    const after = client.events.slice(client.events.indexOf(end) + 1);
    expect(after.filter((e) => e.name === "init" || e.name === "output" || e.name === "resize" || e.name === "end")).toEqual([]);
  });
});
