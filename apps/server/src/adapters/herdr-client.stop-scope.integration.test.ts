import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, expect, it } from "vitest";
import { createHerdrClient } from "./herdr-client.ts";
import { createNoopLogger } from "./logger.ts";

interface GateServer {
  readonly port: number;
  waitFor(tag: string): Promise<void>;
  release(tag: string): void;
  close(): Promise<void>;
}

const tempDirs: string[] = [];

function createTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function readSpawnedPids(spawnsFile: string): number[] {
  if (!existsSync(spawnsFile)) return [];
  return readFileSync(spawnsFile, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => Number(line.trim()));
}

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: unknown) {
    if (err instanceof Error && "code" in err && err.code === "ESRCH") {
      return false;
    }
    throw err;
  }
}

async function startGateServer(): Promise<GateServer> {
  const peers = new Map<string, Socket>();
  const waiters = new Map<string, (() => void)[]>();
  const server = createServer((socket) => {
    const rl = createInterface({ input: socket });
    rl.once("line", (line) => {
      const tag = line.trim();
      rl.close();
      if (tag.length === 0) return;
      peers.set(tag, socket);
      const list = waiters.get(tag);
      if (list === undefined) return;
      waiters.delete(tag);
      for (const resolve of list) resolve();
    });
  });

  const port = await new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      const addr = server.address();
      if (addr === null || typeof addr === "string") {
        reject(new Error("Gate server failed to bind IPv4 port"));
        return;
      }
      resolve(addr.port);
    });
  });

  return {
    port,
    waitFor(tag: string): Promise<void> {
      if (peers.has(tag)) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const list = waiters.get(tag) ?? [];
        list.push(resolve);
        waiters.set(tag, list);
      });
    },
    release(tag: string): void {
      const peer = peers.get(tag);
      if (peer === undefined) throw new Error(`No peer connected for ${tag}`);
      peer.write("go\n");
    },
    close(): Promise<void> {
      for (const peer of peers.values()) peer.destroy();
      peers.clear();
      return new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
}

function writeStopScopeFakeHc(params: {
  readonly dir: string;
  readonly spawnsFile: string;
  readonly gatePort: number;
  readonly framedBehavior: "hold_hello" | "reject_then_trap_sigterm";
}): string {
  const binPath = join(params.dir, "fake-hc-stop-scope");
  const lines = [
    "#!/usr/bin/env node",
    'import { appendFileSync } from "node:fs";',
    'import { createConnection } from "node:net";',
    'import { createInterface } from "node:readline";',
    `const spawnsFile = ${JSON.stringify(params.spawnsFile)};`,
    `const gatePort = ${String(params.gatePort)};`,
    `const framedBehavior = ${JSON.stringify(params.framedBehavior)};`,
    'appendFileSync(spawnsFile, String(process.pid) + "\\n");',
    "function signalGate(tag, onRelease) {",
    '  const sock = createConnection({ host: "127.0.0.1", port: gatePort });',
    '  sock.write(tag + "\\n");',
    '  if (onRelease) createInterface({ input: sock }).once("line", () => onRelease());',
    "}",
    'createInterface({ input: process.stdin }).on("line", (line) => {',
    "  if (line.trim().length === 0) return;",
    "  const req = JSON.parse(line);",
    '  if (req.method === "machine.exec") {',
    '    signalGate("exec_inflight");',
    "    return;",
    "  }",
    '  if (req.method === "hello" && req.params?.framed === true) {',
    '    if (framedBehavior === "hold_hello") {',
    '      signalGate("framed_inflight");',
    "      return;",
    "    }",
    '    signalGate("framed_hold", () => process.exit(0));',
    '    process.on("SIGTERM", () => {',
    '      signalGate("framed_trapped");',
    "    });",
    "    process.stdout.write(",
    '      JSON.stringify({ jsonrpc: "2.0", id: req.id, error: { code: -32000, message: "hello rejected" } }) + "\\n",',
    "    );",
    "  }",
    "});",
  ];
  writeFileSync(binPath, `${lines.join("\n")}\n`, { encoding: "utf8", mode: 0o755 });
  chmodSync(binPath, 0o755);
  return binPath;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

it("terminates in-flight remote exec and framed channel children on close and blocks post-close spawns", async () => {
  const dir = createTempDir("orca-hc-stop-scope-");
  const gate = await startGateServer();
  const spawnsFile = join(dir, "spawns.log");
  const fakeHc = writeStopScopeFakeHc({
    dir,
    spawnsFile,
    gatePort: gate.port,
    framedBehavior: "hold_hello",
  });
  const client = createHerdrClient({
    bin: fakeHc,
    reconnectInitialMs: 20,
    reconnectMaxMs: 100,
    heartbeatTimeoutMs: 10000,
    logger: createNoopLogger(),
  });

  try {
    const inflight = Promise.allSettled([
      client.execOnMachine({
        machineName: "remote1",
        argv: ["git", "status"],
        timeoutSeconds: 10,
      }),
      client.attachTerminalObserve?.({ terminal: "t1" }) ??
        Promise.reject(new Error("missing attachTerminalObserve")),
    ]);
    await Promise.all([gate.waitFor("exec_inflight"), gate.waitFor("framed_inflight")]);

    await client.close();
    expect((await inflight).map((item) => item.status)).toEqual(["rejected", "rejected"]);

    const pidsAfterClose = readSpawnedPids(spawnsFile);
    expect(pidsAfterClose.length).toBeGreaterThanOrEqual(2);
    expect(pidsAfterClose.filter(isPidAlive)).toEqual([]);

    await expect(
      client.execOnMachine({
        machineName: "remote1",
        argv: ["git", "status"],
        timeoutSeconds: 5,
      }),
    ).rejects.toThrow();
    await expect(
      client.attachTerminalObserve?.({ terminal: "t1" }) ?? Promise.resolve(),
    ).rejects.toThrow();
    expect(readSpawnedPids(spawnsFile)).toEqual(pidsAfterClose);
  } finally {
    await client.close();
    await gate.close();
  }
});

it("waits for an already-disconnecting framed channel child to exit before close resolves", async () => {
  const dir = createTempDir("orca-hc-framed-race-");
  const gate = await startGateServer();
  const spawnsFile = join(dir, "spawns.log");
  const fakeHc = writeStopScopeFakeHc({
    dir,
    spawnsFile,
    gatePort: gate.port,
    framedBehavior: "reject_then_trap_sigterm",
  });
  const client = createHerdrClient({
    bin: fakeHc,
    reconnectInitialMs: 20,
    reconnectMaxMs: 100,
    heartbeatTimeoutMs: 10000,
    logger: createNoopLogger(),
  });

  try {
    await expect(
      client.attachTerminalObserve?.({ terminal: "t1" }) ?? Promise.resolve(),
    ).rejects.toThrow();
    await Promise.all([gate.waitFor("framed_hold"), gate.waitFor("framed_trapped")]);

    let closeResolved = false;
    const closing = client.close().then(() => {
      closeResolved = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(closeResolved).toBe(false);

    gate.release("framed_hold");
    await closing;
    expect(closeResolved).toBe(true);
    expect(readSpawnedPids(spawnsFile).filter(isPidAlive)).toEqual([]);
  } finally {
    await client.close();
    await gate.close();
  }
});
