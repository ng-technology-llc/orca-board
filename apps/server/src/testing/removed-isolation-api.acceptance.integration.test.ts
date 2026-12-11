// #343 验收预写，第 1 条（12-09 改单后的版本）：
// - 后台上隔离状态、隔离自检、前台三个出口、拦下列表、放行这七个接口都不存在：用同样的方法、凭证、请求体去请求一个肯定不存在的路径作参照，
//   状态码和返回体都要跟参照一样（「没有这个接口」）；
// - docs/reference/openapi.json 里没有隔离和前台的接口，搜不到 AI 的隔离字段，也搜不到前台的定义（front-gate / front_gate / frontGate，不分大小写）；
// - AI 列表接口和事件流（初始快照、按序号重放）里的每个 AI 都不带隔离字段；
// - 事件流里没有前台变化事件：开着事件流，照以前会触发它的做法（交办人往调研库写一条带私人词的内容，以前会被前台拦下并推一条前台变化事件）
//   请求一次，再让假 herdr-core 报一次终端状态变化当「之后」的标记，读到标记为止都不许出现前台变化事件。
// 只看外面看得到的：真起后台（startServer，临时 ORCA_HOME、端口 0、进程内假 herdr-core），发 HTTP 请求、读事件流。
// 本文件是 #343 验收预写的测试文件，按第 6 条搜索测试的例外不参与搜索。
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  AUTHORIZATION_HEADER,
  CONTRACT_VERSION,
  CONTRACT_VERSION_HEADER,
  deriveLocalProjectId,
  parseJson,
} from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import type { HerdrClientHandlers, HerdrClientPort, HerdrTerminal } from "../adapters/herdr-types.ts";
import { startServer, type RunningServer } from "../index.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const OPENAPI_FILE = join(REPO_ROOT, "docs/reference/openapi.json");
const FIELD = "isolationMode";
const FRONT_GATE_EVENT_KIND = "front_gate_changed";
const BLOCK_ID = "fgb:acceptance343block01";
const BLOCK_FINGERPRINT = "3".repeat(64);
const REMOVED_ENDPOINTS: ReadonlyArray<{ readonly method: "GET" | "POST"; readonly path: string; readonly body?: unknown }> = [
  { method: "GET", path: "/isolation/status" },
  { method: "POST", path: "/isolation/check", body: {} },
  { method: "POST", path: "/front-gate/push", body: {} },
  { method: "POST", path: "/front-gate/github", body: {} },
  { method: "POST", path: "/front-gate/research", body: {} },
  { method: "GET", path: "/front-gate/blocked" },
  {
    method: "POST",
    path: `/front-gate/blocked/${encodeURIComponent(BLOCK_ID)}/approve`,
    body: { blockId: BLOCK_ID, expectedFingerprint: BLOCK_FINGERPRINT },
  },
];
const REFERENCE_MISSING_PATH = "/no-such-endpoint-343";
const REMOVED_PATH_PREFIXES = ["/isolation", "/front-gate"] as const;
// openapi.json 里不许出现的写法（不分大小写）：AI 的隔离字段，前台的各种拼法。
const OPENAPI_FORBIDDEN = [/isolationmode/iu, /front[-_]?gate/iu] as const;
const AGENT_CWD = "/srv/acceptance-343/alpha";
const FAKE_PRIVATE_WORD = "canary-acceptance-343-private";

const JsonObjectSchema = z.record(z.string(), z.unknown());

const tempDirs: string[] = [];
const servers: RunningServer[] = [];

afterEach(async () => {
  while (servers.length > 0) await servers.pop()?.stop();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

function ownerTerminal(state: "done" | "working"): HerdrTerminal {
  return {
    address: "t1",
    name: "claude-main",
    parent: null,
    labels: {},
    argv: ["claude"],
    cwd: AGENT_CWD,
    state: "live",
    created_ms: Date.parse("2026-12-09T08:00:00.000Z"),
    title: "",
    turn: 1,
    reported: true,
    status: { state, app: "claude-code", msg: state === "done" ? "Ready for review" : "Working" },
    status_ms: Date.parse(state === "done" ? "2026-12-09T08:00:01.000Z" : "2026-12-09T08:00:30.000Z"),
    foreground: null,
  };
}

interface StubHerdr {
  readonly client: HerdrClientPort;
  // 让假 herdr-core 报一次「终端开始干活」，后台会因此推一条 agent_upserted。
  readonly reportWorking: () => Promise<void>;
}

function createStubHerdr(): StubHerdr {
  let terminals = [ownerTerminal("done")];
  let handlers: HerdrClientHandlers | null = null;
  const client: HerdrClientPort = {
    start: async (h) => {
      handlers = h;
      await h.onSnapshot({ source: "initial", seq: 1, terminals, machines: [] });
    },
    close: () => Promise.resolve(),
    isConnected: () => true,
    listTerminals: () => Promise.resolve({ terminals, hidden_finished: 0, machines: [] }),
    listMachines: () => Promise.resolve([]),
    execOnMachine: () => Promise.reject(new Error("no remote machines in this test")),
  };
  return {
    client,
    reportWorking: async () => {
      terminals = [ownerTerminal("working")];
      if (handlers === null) throw new Error("herdr stub was not started");
      await handlers.onSnapshot({ source: "missed", seq: 2, terminals, machines: [] });
    },
  };
}

async function startTestServer(stub: StubHerdr = createStubHerdr()): Promise<RunningServer> {
  const root = mkdtempSync(join(tmpdir(), "orca-acceptance-343-api-"));
  tempDirs.push(root);
  const orcaHome = join(root, "orca-home");
  const homeDir = join(root, "home");
  mkdirSync(orcaHome, { recursive: true, mode: 0o700 });
  mkdirSync(homeDir, { recursive: true, mode: 0o700 });
  // 假私人词配置：改之前前台会用它拦下带这个词的外发内容；改之后没人读它。
  const privateCfg = join(root, "fake-private-gitleaks.toml");
  writeFileSync(privateCfg, `[[rules]]\nid = "acceptance-343-private"\nregex = '''${FAKE_PRIVATE_WORD}'''\n`, { mode: 0o600 });
  const server = await startServer({
    configOptions: { env: { ORCA_HOME: orcaHome, ORCA_PORT: "0", ORCA_BOARD_PRIVATE_GITLEAKS: privateCfg }, homeDir },
    herdrClient: stub.client,
    projectResolver: {
      resolveProject: (input) =>
        Promise.resolve({ kind: "local", id: deriveLocalProjectId(input.machineCode, input.cwd), machineCode: input.machineCode, name: "alpha" }),
      lookupRemoteRepo: () => Promise.resolve(null),
      clearCache: () => undefined,
    },
  });
  servers.push(server);
  return server;
}

interface ApiResult {
  readonly status: number;
  readonly text: string;
}

async function api(server: RunningServer, method: "GET" | "POST", path: string, token: string, body?: unknown): Promise<ApiResult> {
  const res = await fetch(`${server.baseUrl}/api${path}`, {
    method,
    headers: {
      [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION,
      [AUTHORIZATION_HEADER]: `Bearer ${token}`,
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, text: await res.text() };
}

function collectAgents(value: unknown, out: Array<Record<string, unknown>>): void {
  if (Array.isArray(value)) {
    for (const item of value) collectAgents(item, out);
    return;
  }
  if (typeof value !== "object" || value === null) return;
  const record = JsonObjectSchema.parse(value);
  const agents = record["agents"];
  if (Array.isArray(agents)) {
    for (const agent of agents) out.push(JsonObjectSchema.parse(agent));
  }
  const agent = record["agent"];
  if (typeof agent === "object" && agent !== null) out.push(JsonObjectSchema.parse(agent));
  for (const [key, child] of Object.entries(record)) {
    if (key !== "agents" && key !== "agent") collectAgents(child, out);
  }
}

function takeSseEvents(buffer: string, events: Array<Record<string, unknown>>): string {
  const lines = buffer.split("\n");
  const rest = lines.pop() ?? "";
  for (const line of lines) {
    const payload = line.startsWith("data:") ? line.slice("data:".length).trim() : "";
    if (payload.startsWith("{")) events.push(parseJson(payload, JsonObjectSchema));
  }
  return rest;
}

interface SseCollector {
  readonly events: ReadonlyArray<Record<string, unknown>>;
  // 等到收到满足条件的事件；流先结束就报错。一直等不到时由测试超时兜底判失败。
  readonly waitFor: (predicate: (event: Record<string, unknown>) => boolean) => Promise<void>;
  readonly close: () => Promise<void>;
}

async function openSse(server: RunningServer, query: string): Promise<SseCollector> {
  const ac = new AbortController();
  const events: Array<Record<string, unknown>> = [];
  const res = await fetch(`${server.baseUrl}/api/events${query}`, {
    headers: { [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION, [AUTHORIZATION_HEADER]: `Bearer ${server.ownerToken}` },
    signal: ac.signal,
  });
  expect(res.status).toBe(200);
  const reader = res.body?.getReader();
  if (reader === undefined) throw new Error("event stream has no body");
  const decoder = new TextDecoder();
  let buffer = "";
  let ended = false;
  let streamError: unknown = null;
  const waiters: Array<() => void> = [];
  const pump = (async () => {
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        if (chunk.value instanceof Uint8Array) buffer = takeSseEvents(buffer + decoder.decode(chunk.value, { stream: true }), events);
        for (const wake of waiters.splice(0)) wake();
      }
    } catch (err: unknown) {
      // 关流时 abort 会让 read 抛错，这是预期的；别的错误留给 waitFor 报出来。
      if (!ac.signal.aborted) streamError = err;
    } finally {
      ended = true;
      for (const wake of waiters.splice(0)) wake();
    }
  })();
  return {
    events,
    waitFor: async (predicate) => {
      while (!events.some(predicate)) {
        if (ended) {
          throw new Error(`event stream ended before the expected event: ${JSON.stringify(events).slice(0, 2000)}`, { cause: streamError });
        }
        await new Promise<void>((wake) => waiters.push(wake));
      }
    },
    close: async () => {
      ac.abort();
      await pump;
    },
  };
}

async function readSseEvents(server: RunningServer, query: string, untilKind: string): Promise<ReadonlyArray<Record<string, unknown>>> {
  const sse = await openSse(server, query);
  try {
    await sse.waitFor((e) => e["kind"] === untilKind);
  } finally {
    await sse.close();
  }
  return sse.events;
}

for (const endpoint of REMOVED_ENDPOINTS) {
  it(`criterion 1: ${endpoint.method} /api${endpoint.path} 不存在（跟请求一个不存在的路径得到的状态码和返回体一样）`, async () => {
    const server = await startTestServer();
    const reference = await api(server, endpoint.method, REFERENCE_MISSING_PATH, server.ownerToken, endpoint.body);
    expect(reference.status).toBe(404);
    const res = await api(server, endpoint.method, endpoint.path, server.ownerToken, endpoint.body);
    expect({ status: res.status, body: res.text }).toEqual({ status: reference.status, body: reference.text });
  });
}

it("criterion 1：openapi.json 里没有隔离和前台的接口，搜不到 AI 的隔离字段和前台的定义", () => {
  const text = readFileSync(OPENAPI_FILE, "utf8");
  const spec = parseJson(text, z.object({ paths: JsonObjectSchema }));
  const paths = Object.keys(spec.paths);
  // 自检：确实读到了接口清单。
  expect(paths).toContain("/agents");
  const removedPaths = paths.filter((path) => REMOVED_PATH_PREFIXES.some((prefix) => path === prefix || path.startsWith(`${prefix}/`)));
  expect(removedPaths, "openapi.json 仍有隔离或前台的接口").toEqual([]);
  const hitLines = text.split("\n").filter((line) => OPENAPI_FORBIDDEN.some((pattern) => pattern.test(line)));
  expect(hitLines, "openapi.json 仍有 AI 的隔离字段或前台的定义").toEqual([]);
});

it("criterion 1：AI 列表接口返回的每个 AI 都不带隔离字段", async () => {
  const server = await startTestServer();
  const res = await api(server, "GET", "/agents", server.ownerToken);
  expect(res.status, res.text).toBe(200);
  const agents: Array<Record<string, unknown>> = [];
  collectAgents(parseJson(res.text, JsonObjectSchema), agents);
  expect(agents.length, res.text).toBeGreaterThan(0);
  const withField = agents.filter((agent) => FIELD in agent);
  expect(withField, res.text).toEqual([]);
});

it("criterion 1：事件流里（初始快照和按序号重放的 agent_upserted）每个 AI 都不带隔离字段", async () => {
  const server = await startTestServer();
  const snapshotEvents = await readSseEvents(server, "", "snapshot");
  const replayEvents = await readSseEvents(server, "?afterSeq=0", "agent_upserted");
  // 自检：两种都真收到了带 AI 的事件。
  expect(snapshotEvents.some((e) => e["kind"] === "snapshot"), JSON.stringify(snapshotEvents)).toBe(true);
  expect(replayEvents.some((e) => e["kind"] === "agent_upserted"), JSON.stringify(replayEvents)).toBe(true);
  const agents: Array<Record<string, unknown>> = [];
  collectAgents([...snapshotEvents, ...replayEvents], agents);
  expect(agents.length).toBeGreaterThan(0);
  const withField = agents.filter((agent) => FIELD in agent);
  expect(withField, JSON.stringify(withField)).toEqual([]);
});

it("criterion 1：照以前会触发前台变化事件的做法请求一次，事件流里也没有前台变化事件", async () => {
  const stub = createStubHerdr();
  const server = await startTestServer(stub);
  const sse = await openSse(server, "");
  try {
    await sse.waitFor((e) => e["kind"] === "snapshot");
    // 以前：前台扫到私人词，拦下并推一条前台变化事件。现在：这个接口不存在，什么也不发生。
    await api(server, "POST", "/front-gate/research", server.ownerToken, { action: "create", content: `research note mentioning ${FAKE_PRIVATE_WORD}` });
    // 「之后」的标记：终端开始干活，后台推一条 agent_upserted；读到它为止，前面该到的事件都已经到了。
    await stub.reportWorking();
    await sse.waitFor((e) => e["kind"] === "agent_upserted" && JSON.stringify(e).includes('"status":"working"'));
  } finally {
    await sse.close();
  }
  const kinds = sse.events.map((e) => e["kind"]);
  expect(kinds.filter((kind) => kind === FRONT_GATE_EVENT_KIND), JSON.stringify(kinds)).toEqual([]);
});
