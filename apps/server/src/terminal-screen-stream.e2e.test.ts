// 验收测试：#327 验收标准第 7 条（订阅方停着不读时后台压着的数据有上限、后台不卡、恢复后追得上）。
// 量法：订阅方停读、终端狂打输出直到后台不再要数据；然后让假 herdr-core 停发，订阅方恢复读、把管道里剩下的全读完。
// 这时读到的 = 后台压着的 + 已经离开后台的（停发那一刻这条 HTTP 连接两端内核里排着的，加上订阅方已读进来没交出的）。
// 后者当场按平台量出来扣掉（Linux 读 /proc/net/tcp*，macOS 用 lsof）；那是 SSE 文本，output 是 base64，至少放大 4/3，所以按原始字节最多算它的 3/4。
import { expect, it } from "vitest";
import type { FakeHerdrCore } from "./terminal-screen-stream-core-test-fixture.ts";
import { ScreenStreamClient, loopbackQueuedBytes, ownerHeaders, waitUntil, withScreenStreamEnv } from "./terminal-screen-stream-test-fixture.ts";

const FLOOD = { address: "t3", name: "flood-113x37", cols: 113, rows: 37 } as const;
const OTHER = { address: "t4", name: "other-100x30", cols: 100, rows: 30 } as const;
const MIB = 1024 * 1024;
const HELD_BACK_LIMIT_BYTES = 1 * MIB;
const FLOOD_BYTES = 24 * MIB;
const LINES_PER_CHUNK = 64;
const LAST_LINE = `vt327-last-line-${String(process.pid)}`;

function floodChunks(): string[] {
  const chunks: string[] = [];
  const body = "x".repeat(1000);
  const lineCount = Math.ceil(FLOOD_BYTES / 1024);
  for (let i = 0; i < lineCount; i += LINES_PER_CHUNK) {
    const lines: string[] = [];
    for (let j = i; j < Math.min(i + LINES_PER_CHUNK, lineCount); j += 1) lines.push(`flood ${String(j).padStart(6, "0")} ${body}\r\n`);
    chunks.push(lines.join(""));
  }
  return chunks;
}

function sentTo(core: FakeHerdrCore, address: string): number {
  return core.attaches(address).reduce((sum, a) => sum + a.dataSent, 0);
}

/** True once `sample()` has stayed the same for `quietMs`. */
function quietFor(sample: () => number, quietMs: number): () => boolean {
  let last = sample();
  let since = performance.now();
  return () => {
    const now = performance.now();
    const value = sample();
    if (value !== last) {
      last = value;
      since = now;
      return false;
    }
    return now - since >= quietMs;
  };
}

async function openStream(core: FakeHerdrCore, baseUrl: string, token: string, terminal: typeof FLOOD | typeof OTHER): Promise<ScreenStreamClient> {
  const client = new ScreenStreamClient(baseUrl, token, `m1:${terminal.address}`);
  await client.waitForEvent("init", 2000);
  await waitUntil(core, () => core.attaches(terminal.address).some((a) => a.closedBy === null), 2000, `open attach on ${terminal.address}`);
  return client;
}

/**
 * Offers the flood as fast as the backend takes it; once the backend has stopped taking data for 300 ms the rest
 * goes in at once (herdr-core then drops the backlog over 4 MiB and keeps a full-screen redraw, as the real one does).
 */
async function pumpFlood(core: FakeHerdrCore): Promise<void> {
  const chunks = floodChunks();
  let next = 0;
  let offered = 0;
  const caughtUp = (): boolean => sentTo(core, FLOOD.address) >= offered - 512 * 1024;
  while (next < chunks.length) {
    const chunk = chunks[next] ?? "";
    core.write(FLOOD.address, chunk);
    offered += Buffer.byteLength(chunk, "utf8");
    next += 1;
    const quiet = quietFor(() => sentTo(core, FLOOD.address), 300);
    await waitUntil(core, () => caughtUp() || quiet(), 5000, "backend takes the flood or stops taking it");
    if (!caughtUp()) break;
  }
  for (const chunk of chunks.slice(next)) core.write(FLOOD.address, chunk);
  core.write(FLOOD.address, `${LAST_LINE}\r\n`);
}

async function expectOtherTerminalAndBackendResponsive(core: FakeHerdrCore, other: ScreenStreamClient, baseUrl: string, token: string): Promise<void> {
  const from = other.events.length;
  const startedAt = performance.now();
  core.write(OTHER.address, "vt327-other-terminal-still-flows\r\n");
  const arrivedAt = await other.waitFor(() => other.outputSince(from).includes("vt327-other-terminal-still-flows"), 1000, "other terminal output");
  expect(arrivedAt - startedAt).toBeLessThan(1000);

  const askedAt = performance.now();
  const res = await fetch(`${baseUrl}/api/agents`, { headers: ownerHeaders(token) });
  expect(res.status).toBe(200);
  await res.text();
  expect(performance.now() - askedAt).toBeLessThan(1000);
}

it("第 7 条：订阅方停着不读、终端狂打输出时，后台为这一路压着的数据不超过 1 MiB，后台不卡、别的终端照常，恢复读以后追得上最后一行", async () => {
  await withScreenStreamEnv([FLOOD, OTHER], async ({ core, server }) => {
    const flood = await openStream(core, server.baseUrl, server.ownerToken, FLOOD);
    await flood.waitFor(() => flood.outputBytes > 0, 2000, "first paint");
    const sawLastLine = flood.watchOutput(LAST_LINE);
    flood.pause();
    const other = await openStream(core, server.baseUrl, server.ownerToken, OTHER);

    await pumpFlood(core);
    await waitUntil(core, quietFor(() => sentTo(core, FLOOD.address), 500), 10000, "backend stops taking flood data");
    await expectOtherTerminalAndBackendResponsive(core, other, server.baseUrl, server.ownerToken);

    core.setFrozen(FLOOD.address, true);
    const leftBackend = loopbackQueuedBytes(flood.localPort(), server.port) + flood.bufferedBytes();
    const receivedBeforeResume = flood.outputBytes;
    flood.resume();
    await waitUntil(core, quietFor(() => flood.outputBytes, 500), 10000, "subscriber drained what was already sent");
    const drained = flood.outputBytes - receivedBeforeResume;
    const heldByBackendAtLeast = drained - Math.floor((leftBackend * 3) / 4);
    expect(heldByBackendAtLeast).toBeLessThanOrEqual(HELD_BACK_LIMIT_BYTES);

    core.setFrozen(FLOOD.address, false);
    await flood.waitFor(sawLastLine, 10000, "last line after resume");
    flood.close();
    other.close();
  });
});
