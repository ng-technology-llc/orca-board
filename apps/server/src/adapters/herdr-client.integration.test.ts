import {
  chmodSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHerdrClient } from "./herdr-client.ts";
import type { HerdrSnapshotPayload } from "./herdr-types.ts";
import { createNoopLogger } from "./logger.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFakeHcBinary(dir: string, stateFile: string): string {
  const binPath = join(dir, "fake-hc");
  const script = [
    "#!/usr/bin/env node",
    'import { createInterface } from "node:readline";',
    'import { existsSync, readFileSync, writeFileSync } from "node:fs";',
    `const stateFile = ${JSON.stringify(stateFile)};`,
    "function nextSubCount() {",
    "  const n = existsSync(stateFile) ? Number(readFileSync(stateFile, 'utf8')) + 1 : 1;",
    "  writeFileSync(stateFile, String(n), 'utf8');",
    "  return n;",
    "}",
    "const rl = createInterface({ input: process.stdin });",
    "rl.on('line', (line) => {",
    "  if (!line.trim()) return;",
    "  const msg = JSON.parse(line);",
    "  const { id, method, params } = msg;",
    "  if (method === 'events.subscribe') {",
    "    const count = nextSubCount();",
    "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { seq: count, terminals: [] } }) + '\\n');",
    "    if (count === 1) {",
    "      setTimeout(() => {",
    "        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', method: 'missed', params: { seq: 2, terminals: [] } }) + '\\n');",
    "        setTimeout(() => process.exit(1), 40);",
    "      }, 40);",
    "    }",
    "    return;",
    "  }",
    "  if (method === 'terminal.list') {",
    "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { terminals: [], hidden_finished: 0, machines: [{ name: 'remote1', target: 'ssh', id: 'm-id-1', host: 'h1', session: 's1', version: '0.1.23', state: 'connected' }] } }) + '\\n');",
    "    return;",
    "  }",
    "  if (method === 'machine.list') {",
    "    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { machines: [{ name: 'remote1', target: 'ssh', id: 'm-id-1', host: 'h1', session: 's1', version: '0.1.23', state: 'connected' }] } }) + '\\n');",
    "    return;",
    "  }",
    "  if (method === 'machine.exec') {",
    "    const slow = Array.isArray(params?.argv) && params.argv.includes('slow');",
    "    const reply = () => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result: { code: 0, signal: null, stdout: Buffer.from('ok').toString('base64'), stderr: '', truncated: false, timed_out: false, ms: slow ? 250 : 5 } }) + '\\n');",
    "    if (slow) setTimeout(reply, 250); else reply();",
    "    return;",
    "  }",
    "});",
  ].join("\n");
  writeFileSync(binPath, `${script}\n`, { encoding: "utf8", mode: 0o755 });
  chmodSync(binPath, 0o755);
  return binPath;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe("herdr client multi-connection & reconnect integration", () => {
  it("isolates slow remote machine.exec from main RPC channel and reconnects with snapshot alignment", async () => {
    const dir = makeTempDir("orca-fake-hc-");
    const fakeHc = writeFakeHcBinary(dir, join(dir, "sub-count.txt"));
    const snapshots: HerdrSnapshotPayload[] = [];
    let resolveReconnected: (() => void) | null = null;
    const reconnectedPromise = new Promise<void>((resolve) => {
      resolveReconnected = resolve;
    });

    const client = createHerdrClient({
      bin: fakeHc,
      reconnectInitialMs: 50,
      reconnectMaxMs: 200,
      heartbeatTimeoutMs: 10000,
      logger: createNoopLogger(),
    });

    await client.start({
      onSnapshot(snapshot) {
        snapshots.push(snapshot);
        if (snapshot.source === "reconnect" && resolveReconnected !== null) {
          resolveReconnected();
        }
      },
      onEvent() {
        // no-op
      },
    });

    // Wait for reconnect triggered by first events.subscribe exiting
    await reconnectedPromise;
    expect(snapshots.map((s) => s.source)).toContain("initial");
    expect(snapshots.map((s) => s.source)).toContain("reconnect");

    // Slow remote exec on dedicated connection must NOT block main RPC channel (#66)
    let slowFinished = false;
    const slowExec = client
      .execOnMachine({
        machineName: "remote1",
        argv: ["git", "slow"],
        timeoutSeconds: 3,
      })
      .then((res) => {
        slowFinished = true;
        return res;
      });

    const listRes = await client.listTerminals(true);
    const mainRpcFinishedFirst = !slowFinished;
    const execRes = await slowExec;

    expect(listRes.machines).toHaveLength(1);
    expect(mainRpcFinishedFirst).toBe(true);
    expect(Buffer.from(execRes.stdout, "base64").toString("utf8")).toBe("ok");

    await client.close();
  });
});
