// 验收测试：#328 第 5 条（流断了会自动重连，重连后画面接上最新的屏），含工单补充：后台到 herdr-core 的分帧连接出错时
// 流里收到 end（reason 为 disconnected），看板要当断线重新订阅，不能当终端结束。工人要提供的 data-testid 见 board-live-terminal.e2e.test.ts 开头。
// 三种断法：浏览器到后台的网断（经测试代理全断、断着时连不上）、后台重启（停掉再起一个新的，数据目录不变）、后台到 herdr-core 的分帧连接断。
// 断着的时候终端打出新的一行，重连后画面上要有这一行（接上的是最新的屏）；之后新打的字 1 秒内照常看得到；全程不标已结束。
// 重连给 10 秒（小单没写时限，取一个宽松的上限）。
import { expect, it } from "vitest";
import { SHELL, eventually, openPlainTerminal, waitScreenShows, withLiveBoard, type LiveBoard } from "./board-live-terminal-test-fixture.ts";

const OPEN_SHELL = `查看终端 ${SHELL.name} 的画面`;

const RECONNECT_MS = 10_000;

async function openShellLive(board: LiveBoard, ready: string): Promise<void> {
  board.core.write(SHELL.address, `${ready}\r\n`);
  await openPlainTerminal(board.page, OPEN_SHELL);
  await waitScreenShows(board.page, ready, 5000);
}

/** Milliseconds from the terminal printing a fresh line until the live screen shows it. */
async function freshLineLatency(board: LiveBoard, marker: string): Promise<number> {
  const startedAt = performance.now();
  board.core.write(SHELL.address, `${marker}\r\n`);
  await waitScreenShows(board.page, marker, 2000);
  return performance.now() - startedAt;
}

async function endedMarks(board: LiveBoard): Promise<number> {
  return board.page.getByTestId("terminal-ended-mark").count();
}

it("第 5 条：网断（浏览器到后台的连接全断，断着时连不上），恢复后画面 10 秒内自动重连，接上断网期间终端打出的最新内容；之后新打的字 1 秒内看得到，不标已结束", async () => {
  await withLiveBoard("zh-CN", async (board) => {
    await openShellLive(board, "vt328-net-before");
    const refusedBefore = board.net.refused;
    board.net.cut();
    board.core.write(SHELL.address, "vt328-net-during\r\n");
    await eventually(() => board.net.refused > refusedBefore, 3000);
    board.net.restore();
    await waitScreenShows(board.page, "vt328-net-during", RECONNECT_MS);
    expect(await freshLineLatency(board, "vt328-net-after")).toBeLessThan(1000);
    expect(await endedMarks(board)).toBe(0);
  });
});

it("第 5 条：后台重启（停掉后台，停着时终端打出新内容，再起一个新后台），画面 10 秒内自动重连并接上最新内容；之后新打的字 1 秒内看得到，不标已结束", async () => {
  await withLiveBoard("zh-CN", async (board) => {
    await openShellLive(board, "vt328-restart-before");
    await board.restartBackend(() => { board.core.write(SHELL.address, "vt328-restart-during\r\n"); });
    await waitScreenShows(board.page, "vt328-restart-during", RECONNECT_MS);
    expect(await freshLineLatency(board, "vt328-restart-after")).toBeLessThan(1000);
    expect(await endedMarks(board)).toBe(0);
  });
});

it("第 5 条（工单补充）：后台到 herdr-core 的分帧连接断了（流里收到 end，reason 为 disconnected），看板当断线重新订阅、不当终端结束：不标已结束，画面接上断开后终端打出的内容", async () => {
  await withLiveBoard("zh-CN", async (board) => {
    await openShellLive(board, "vt328-link-before");
    expect(board.tap.cutFramed()).toBeGreaterThan(0);
    board.core.write(SHELL.address, "vt328-link-during\r\n");
    await waitScreenShows(board.page, "vt328-link-during", RECONNECT_MS);
    expect(await freshLineLatency(board, "vt328-link-after")).toBeLessThan(1000);
    expect(await endedMarks(board)).toBe(0);
  });
});
