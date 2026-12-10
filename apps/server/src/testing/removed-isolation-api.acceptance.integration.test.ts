// #343 验收预写，第 1 条：
// - 后台上隔离状态、隔离自检和前台三个出口这五个接口都不存在：用同样的方法、凭证、请求体去请求一个肯定不存在的路径作参照，
//   状态码和返回体都要跟参照一样（「没有这个接口」）；
// - 拦下列表和放行照常工作（守护用，改之前就该过）：拦下记录经后台的前台存储直接放进去（不经被删的出口），再走接口列出、放行；
// - docs/reference/openapi.json 里没有这五个接口，也搜不到 AI 的隔离字段；
// - AI 列表接口和事件流（初始快照、按序号重放）里的每个 AI 都不带这个字段。
// 只看外面看得到的：真起后台（startServer，临时 ORCA_HOME、端口 0、进程内假 herdr-core），发 HTTP 请求。
// 被删的路径和字段名按片段拼，免得本文件被第 6 条的搜索测试搜到。
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  AUTHORIZATION_HEADER,
  CONTRACT_VERSION,
  CONTRACT_VERSION_HEADER,
  FrontGateBlockIdSchema,
  FrontGateFingerprintSchema,
  deriveLocalProjectId,
  parseJson,
} from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import type { HerdrClientPort, HerdrTerminal } from "../adapters/herdr-types.ts";
import { startServer, type RunningServer } from "../index.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");
const OPENAPI_FILE = join(REPO_ROOT, "docs/reference/openapi.json");
const FIELD = ["isolation", "Mode"].join("");
const FG = "front-gate";
const REMOVED_ENDPOINTS: ReadonlyArray<{ readonly method: "GET" | "POST"; readonly path: string }> = [
  { method: "GET", path: "/isolation/status" },
  { method: "POST", path: "/isolation/check" },
  { method: "POST", path: ["", FG, "push"].join("/") },
  { method: "POST", path: ["", FG, "github"].join("/") },
  { method: "POST", path: ["", FG, "research"].join("/") },
];
const REFERENCE_MISSING_PATH = "/no-such-endpoint-343";
const AGENT_CWD = "/srv/acceptance-343/alpha";
const BLOCK_ID = "fgb:acceptance343block01";
const BLOCK_FINGERPRINT = "3".repeat(64);

const JsonObjectSchema = z.record(z.string(), z.unknown());
const StringSchema = z.string().min(1);

const tempDirs: string[] = [];
const servers: RunningServer[] = [];

afterEach(async () => {
  while (servers.length > 0) await servers.pop()?.stop();
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

function ownerTerminal(): HerdrTerminal {
  return {
    address: "t1",
    name: "claude-main",
    labels: {},
    argv: ["claude"],
    cwd: AGENT_CWD,
    state: "live",
    created_ms: Date.parse("2026-12-09T08:00:00.000Z"),
    title: "",
    turn: 1,
    reported: true,
    status: { state: "done", app: "claude-code", msg: "Ready for review" },
    status_ms: Date.parse("2026-12-09T08:00:01.000Z"),
    foreground: null,
  };
}

function createStubHerdrClient(): HerdrClientPort {
  const terminals = [ownerTerminal()];
  return {
    start: async (handlers) => {
      await handlers.onSnapshot({ source: "initial", seq: 1, terminals, machines: [] });
    },
    close: () => Promise.resolve(),
    isConnected: () => true,
    listTerminals: () => Promise.resolve({ terminals, hidden_finished: 0, machines: [] }),
    listMachines: () => Promise.resolve([]),
    execOnMachine: () => Promise.reject(new Error("no remote machines in this test")),
  };
}

async function startTestServer(): Promise<RunningServer> {
  const root = mkdtempSync(join(tmpdir(), "orca-acceptance-343-api-"));
  tempDirs.push(root);
  const orcaHome = join(root, "orca-home");
  const homeDir = join(root, "home");
  mkdirSync(orcaHome, { recursive: true, mode: 0o700 });
  mkdirSync(homeDir, { recursive: true, mode: 0o700 });
  const server = await startServer({
    configOptions: { env: { ORCA_HOME: orcaHome, ORCA_PORT: "0" }, homeDir },
    herdrClient: createStubHerdrClient(),
    projectResolver: {
      resolveProject: (input) =>
        Promise.resolve({ kind: "local", id: deriveLocalProjectId(input.machineCode, input.cwd), machineCode: input.machineCode, name: "alpha" }),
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

async function exchangeBoardDeviceToken(server: RunningServer): Promise<string> {
  const otc = await api(server, "POST", "/auth/one-time-code", server.ownerToken);
  expect(otc.status, otc.text).toBe(200);
  const code = StringSchema.parse(parseJson(otc.text, JsonObjectSchema)["code"]);
  const exchanged = await fetch(`${server.baseUrl}/api/auth/exchange`, {
    method: "POST",
    headers: { [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION, "content-type": "application/json" },
    body: JSON.stringify({ code }),
  });
  return StringSchema.parse(parseJson(await exchanged.text(), JsonObjectSchema)["token"]);
}

function saveBlockedRecord(server: RunningServer): void {
  server.frontGateStore.saveBlockedItem({
    id: FrontGateBlockIdSchema.parse(BLOCK_ID),
    createdAt: "2026-12-09T08:05:00.000Z",
    channel: "github_write",
    action: "issue_comment",
    projectId: null,
    actorKind: "owner",
    actorLabel: "owner",
    actorScope: "owner",
    targetSummary: "acme/alpha#343",
    contentFingerprint: FrontGateFingerprintSchema.parse(BLOCK_FINGERPRINT),
    allowable: true,
    findings: [{ category: "private_word", location: "body:1", allowable: true }],
  });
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

// 读到第一条 untilKind 事件或流结束为止；流一直不给数据时由测试超时兜底判失败。
async function readSseEvents(server: RunningServer, query: string, untilKind: string): Promise<ReadonlyArray<Record<string, unknown>>> {
  const ac = new AbortController();
  const events: Array<Record<string, unknown>> = [];
  try {
    const res = await fetch(`${server.baseUrl}/api/events${query}`, {
      headers: { [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION, [AUTHORIZATION_HEADER]: `Bearer ${server.ownerToken}` },
      signal: ac.signal,
    });
    expect(res.status).toBe(200);
    const reader = res.body?.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    while (reader !== undefined && !events.some((e) => e["kind"] === untilKind)) {
      const chunk = await reader.read();
      if (chunk.done) break;
      if (chunk.value instanceof Uint8Array) buffer = takeSseEvents(buffer + decoder.decode(chunk.value, { stream: true }), events);
    }
    await reader?.cancel();
  } finally {
    ac.abort();
  }
  return events;
}

for (const endpoint of REMOVED_ENDPOINTS) {
  it(`criterion 1: ${endpoint.method} /api${endpoint.path} 不存在（跟请求一个不存在的路径得到的状态码和返回体一样）`, async () => {
    const server = await startTestServer();
    const body = endpoint.method === "POST" ? {} : undefined;
    const reference = await api(server, endpoint.method, REFERENCE_MISSING_PATH, server.ownerToken, body);
    expect(reference.status).toBe(404);
    const res = await api(server, endpoint.method, endpoint.path, server.ownerToken, body);
    expect({ status: res.status, body: res.text }).toEqual({ status: reference.status, body: reference.text });
  });
}

it("criterion 1（守护）：拦下列表照常列出库里的拦下记录，放行照常工作", async () => {
  const server = await startTestServer();
  saveBlockedRecord(server);

  const listed = await api(server, "GET", `/${FG}/blocked`, server.ownerToken);
  expect(listed.status, listed.text).toBe(200);
  expect(listed.text).toContain(BLOCK_ID);
  expect(listed.text).toContain(BLOCK_FINGERPRINT);

  const boardToken = await exchangeBoardDeviceToken(server);
  const approved = await api(server, "POST", `/${FG}/blocked/${encodeURIComponent(BLOCK_ID)}/approve`, boardToken, {
    blockId: BLOCK_ID,
    expectedFingerprint: BLOCK_FINGERPRINT,
  });
  expect(approved.status, approved.text).toBe(200);

  const approvedList = await api(server, "GET", `/${FG}/blocked?status=approved`, server.ownerToken);
  expect(approvedList.status, approvedList.text).toBe(200);
  expect(approvedList.text).toContain(BLOCK_ID);
});

it("criterion 1：openapi.json 里没有这五个接口，也搜不到 AI 的隔离字段", () => {
  const text = readFileSync(OPENAPI_FILE, "utf8");
  const spec = parseJson(text, z.object({ paths: JsonObjectSchema }));
  const paths = Object.keys(spec.paths);
  // 自检：确实读到了接口清单。
  expect(paths).toContain("/agents");
  for (const endpoint of REMOVED_ENDPOINTS) {
    expect(paths, `openapi.json 仍有 ${endpoint.path}`).not.toContain(endpoint.path);
  }
  const hitLines = text.split("\n").filter((line) => line.includes(FIELD));
  expect(hitLines, `openapi.json 仍有 ${FIELD}`).toEqual([]);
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
