import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONTRACT_VERSION, CONTRACT_VERSION_HEADER, parseJson } from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { startServer } from "./index.ts";
import { closeHttpServerGracefully, listenHttpServer } from "./server-lifecycle.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeStatefulFakeHc(dir: string, stateFile: string): string {
  const binPath = join(dir, "fake-hc");
  const script = [
    "#!/usr/bin/env node",
    'import { readFileSync } from "node:fs";',
    'import { createInterface } from "node:readline";',
    `const stateFile = ${JSON.stringify(stateFile)};`,
    "const loadTerminals = () => JSON.parse(readFileSync(stateFile, 'utf8'));",
    "const rl = createInterface({ input: process.stdin });",
    "let subscribed = false;",
    "rl.on('line', (line) => {",
    "  if (!line.trim() || subscribed) return;",
    "  const { id, method } = JSON.parse(line);",
    "  const terminals = loadTerminals();",
    "  if (method === 'events.subscribe') { subscribed = true; process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { seq: 1, terminals } }) + '\\n'); }",
    "  else if (method === 'hello') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { core: { id: 'local-core', name: 'local-host' } } }) + '\\n');",
    "  else if (method === 'terminal.list') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { terminals, hidden_finished: 0, machines: [] } }) + '\\n');",
    "  else if (method === 'machine.list') process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { machines: [] } }) + '\\n');",
    "});",
  ].join("\n");
  writeFileSync(binPath, `${script}\n`, { encoding: "utf8", mode: 0o755 });
  chmodSync(binPath, 0o755);
  return binPath;
}

function makeTerminal(statusState: "working" | "done", turn: number, cwd: string) {
  return {
    address: "t1",
    name: "claude-worker",
    labels: {},
    argv: ["claude"],
    cwd,
    state: "live",
    created_ms: Date.parse("2026-12-06T10:00:00.000Z"),
    title: "",
    turn,
    reported: true,
    status: { state: statusState, app: "claude-code", msg: "" },
    status_ms: Date.parse("2026-12-06T10:00:05.000Z"),
    foreground: null,
  };
}

function parseSseDataEvents(raw: string): readonly Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const line of raw.split("\n")) {
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (payload.length === 0) continue;
    out.push(parseJson(payload, z.record(z.string(), z.unknown())));
  }
  return out;
}

async function readSseChunkUntil(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  marker: string,
): Promise<string> {
  const decoder = new TextDecoder();
  let collected = "";
  while (!collected.includes(marker)) {
    const chunk = await reader.read();
    if (chunk.done) break;
    if (chunk.value instanceof Uint8Array) {
      collected += decoder.decode(chunk.value, { stream: true });
    }
  }
  return collected;
}

async function readSseToEnd(
  reader: ReadableStreamDefaultReader<Uint8Array>,
): Promise<string> {
  const decoder = new TextDecoder();
  let collected = "";
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) break;
    if (chunk.value instanceof Uint8Array) {
      collected += decoder.decode(chunk.value, { stream: true });
    }
  }
  return collected;
}

async function fetchReplayedEvents(
  baseUrl: string,
  ownerToken: string,
  afterSeq: number,
  marker: string,
): Promise<readonly Record<string, unknown>[]> {
  const ac = new AbortController();
  const res = await fetch(`${baseUrl}/api/events`, {
    headers: {
      [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION,
      authorization: `Bearer ${ownerToken}`,
      "last-event-id": String(afterSeq),
    },
    signal: ac.signal,
  });
  expect(res.status).toBe(200);
  const reader = res.body?.getReader();
  const raw = reader !== undefined ? await readSseChunkUntil(reader, marker) : "";
  await reader?.cancel();
  ac.abort();
  return parseSseDataEvents(raw);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

it("drains SSE cleanly on graceful stop and replays pre-stop and downtime events after restart", async () => {
  const root = makeTempDir("orca-graceful-restart-");
  const stateFile = join(root, "terminals.json");
  const orcaHome = join(root, "orca-home");
  writeFileSync(stateFile, JSON.stringify([makeTerminal("done", 1, root)]), "utf8");
  const env = {
    HOME: root,
    ORCA_HOME: orcaHome,
    ORCA_HC_BIN: writeStatefulFakeHc(root, stateFile),
    ORCA_PORT: "0",
    HC_SESSION: "graceful-restart-test",
  };

  const server1 = await startServer({ configOptions: { env } });
  const fixedEnv = { ...env, ORCA_PORT: String(server1.port) };

  const health1 = await fetch(`${server1.baseUrl}/health`);
  expect(health1.status).toBe(200);
  expect(
    parseJson(
      await health1.text(),
      z.object({ ok: z.boolean(), shuttingDown: z.boolean(), pid: z.number().int().positive(), startedAt: z.string() }),
    ),
  ).toMatchObject({ ok: true, shuttingDown: false });

  const sseRes = await fetch(`${server1.baseUrl}/api/events`, {
    headers: { [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION, authorization: `Bearer ${server1.ownerToken}` },
  });
  expect(sseRes.status).toBe(200);
  const reader = sseRes.body?.getReader();
  expect(reader).toBeDefined();
  const initialRaw = reader !== undefined ? await readSseChunkUntil(reader, '"kind":"snapshot"') : "";
  const snapshotSeq = z.number().int().parse(parseSseDataEvents(initialRaw)[0]?.["seq"]);

  const markRes = await fetch(`${server1.baseUrl}/api/agents/m1:t1/read`, {
    method: "POST",
    headers: { [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION, authorization: `Bearer ${server1.ownerToken}`, "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  expect(markRes.status).toBe(200);

  const stopPromise = server1.stop();
  const remainingRaw = reader !== undefined ? await readSseToEnd(reader) : "";
  await stopPromise;
  expect(server1.isShuttingDown()).toBe(true);
  expect(existsSync(server1.config.paths.lockFile)).toBe(false);
  expect(remainingRaw).toContain('"kind":"agent_upserted"');

  writeFileSync(stateFile, JSON.stringify([makeTerminal("done", 2, root)]), "utf8");
  const server2 = await startServer({ configOptions: { env: fixedEnv } });
  try {
    const events = await fetchReplayedEvents(server2.baseUrl, server2.ownerToken, snapshotSeq, '"turnSeq":2');
    const upserts = events.filter((ev) => ev["kind"] === "agent_upserted");
    const statuses = upserts.map((ev) => z.object({ status: z.string(), turnSeq: z.number() }).parse(ev["agent"]));
    expect(statuses).toContainEqual({ status: "idle", turnSeq: 1 });
    expect(statuses).toContainEqual({ status: "new_reply", turnSeq: 2 });

    const opLog = readFileSync(join(server2.config.paths.logDir, "operation.jsonl"), "utf8");
    expect(opLog).toContain("server_stopped");
    expect(opLog).toContain("server_started");
  } finally {
    await server2.stop();
  }
});

it("force-closes stalled in-flight HTTP connections after shutdown grace deadline", async () => {
  const arrived = Promise.withResolvers<boolean>();
  const release = Promise.withResolvers<Response>();
  const { server, boundPort } = await listenHttpServer(
    () => {
      arrived.resolve(true);
      return release.promise;
    },
    "127.0.0.1",
    0,
  );

  const stalledFetch = fetch(`http://127.0.0.1:${String(boundPort)}/slow`).then(
    () => "resolved",
    (err: unknown) => `aborted:${err instanceof Error ? err.message : String(err)}`,
  );
  await arrived.promise;

  const outcome = await closeHttpServerGracefully(server, 80);
  expect(outcome.forced).toBe(true);
  release.resolve(new Response("late", { status: 200 }));
  expect(await stalledFetch).toMatch(/^aborted:/u);
});
