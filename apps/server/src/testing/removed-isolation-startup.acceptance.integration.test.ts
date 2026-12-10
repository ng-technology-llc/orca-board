// #343 验收预写，第 3 条：后台启动不跑隔离自检、不起探针监听。
// 只看外面看得到的三样，都在真起后台（startServer，临时 ORCA_HOME、端口 0、进程内假 herdr-core）时观察：
// - 启动过程中整个进程只开一个监听端口（就是后台自己的 HTTP 端口）：在 node:net 的 Server.prototype.listen 上计数；
//   以前的自检会另开回环和局域网探针端口；
// - 假 herdr-core 报告一台已连接、名字像以前单独给 AI 用的那台电脑（orca-ai），启动过程中后台不往这台电脑发任何远程命令；
//   以前的自检会往它上面发探针脚本；
// - 启动后的日志里没有任何 isolation 开头的记录（以前启动时总会记一条自检结果，没配也记）。
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { Server } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { HerdrClientPort, RemoteExecParams } from "../adapters/herdr-types.ts";
import { startServer, type RunningServer } from "../index.ts";

const AI_LOOKING_MACHINE = {
  name: "orca-ai",
  target: "via",
  id: "hc-acceptance-343-m2",
  host: "orca-ai",
  session: "acceptance-343",
  version: "1.0.0",
  state: "connected" as const,
};

const tempDirs: string[] = [];
const servers: RunningServer[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  while (servers.length > 0) await servers.pop()?.stop();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

function createStubHerdrClient(execCalls: RemoteExecParams[]): HerdrClientPort {
  const machines = [AI_LOOKING_MACHINE];
  return {
    start: async (handlers) => {
      await handlers.onSnapshot({ source: "initial", seq: 1, terminals: [], machines });
    },
    close: () => Promise.resolve(),
    isConnected: () => true,
    listTerminals: () => Promise.resolve({ terminals: [], hidden_finished: 0, machines }),
    listMachines: () => Promise.resolve(machines),
    execOnMachine: (params) => {
      execCalls.push(params);
      return Promise.reject(new Error("remote exec is not expected during startup"));
    },
  };
}

async function startObservedServer(): Promise<{ readonly server: RunningServer; readonly listenCount: number; readonly execCalls: readonly RemoteExecParams[] }> {
  const root = mkdtempSync(join(tmpdir(), "orca-acceptance-343-startup-"));
  tempDirs.push(root);
  const orcaHome = join(root, "orca-home");
  const homeDir = join(root, "home");
  mkdirSync(orcaHome, { recursive: true, mode: 0o700 });
  mkdirSync(homeDir, { recursive: true, mode: 0o700 });
  const execCalls: RemoteExecParams[] = [];
  const listenSpy = vi.spyOn(Server.prototype, "listen");
  const server = await startServer({
    configOptions: { env: { ORCA_HOME: orcaHome, ORCA_PORT: "0" }, homeDir },
    herdrClient: createStubHerdrClient(execCalls),
  });
  servers.push(server);
  const listenCount = listenSpy.mock.calls.length;
  listenSpy.mockRestore();
  return { server, listenCount, execCalls: [...execCalls] };
}

function readAllLogText(logDir: string): string {
  const parts: string[] = [];
  const walk = (dir: string): void => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else parts.push(readFileSync(full, "utf8"));
    }
  };
  walk(logDir);
  return parts.join("\n");
}

it("criterion 3：后台启动过程中只开后台自己的 HTTP 监听端口，不另开探针监听", async () => {
  const { server, listenCount } = await startObservedServer();
  // 自检：后台确实在监听。
  const health = await fetch(`${server.baseUrl}/health`);
  expect(health.status).toBe(200);
  expect(listenCount).toBe(1);
});

it("criterion 3：有一台名字像以前单独给 AI 用的已连接电脑时，后台启动不往它上面发任何远程命令（不跑自检探针）", async () => {
  const { execCalls } = await startObservedServer();
  const summary = execCalls.map((call) => `${call.machineName}: ${call.argv.join(" ").slice(0, 80)}`);
  expect(summary).toEqual([]);
});

it("criterion 3：后台启动后的日志里没有隔离自检的记录", async () => {
  const { server } = await startObservedServer();
  const logDir = server.config.paths.logDir;
  await server.stop();
  servers.pop();
  const text = readAllLogText(logDir);
  // 自检：日志确实写了启动记录。
  expect(text).toContain("server_started");
  const hits = text.split("\n").filter((line) => /isolation/iu.test(line));
  expect(hits).toEqual([]);
});
