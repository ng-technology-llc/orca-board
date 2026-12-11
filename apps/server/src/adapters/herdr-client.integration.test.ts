import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { afterEach, expect, it } from "vitest";
import { z } from "zod";
import { createHerdrClient } from "./herdr-client.ts";
import {
  HerdrDispatchDeniedError,
  openHerdrConnection,
  openHerdrDispatchConnection,
} from "./herdr-connection.ts";
import { HerdrSendResultSchema, type HerdrSnapshotPayload } from "./herdr-types.ts";
import { createNoopLogger } from "./logger.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

interface Signal {
  readonly promise: Promise<void>;
  trigger(): void;
}

function createSignal(): Signal {
  let resolveFn: (() => void) | null = null;
  const promise = new Promise<void>((resolve) => {
    resolveFn = resolve;
  });
  return {
    promise,
    trigger(): void {
      resolveFn?.();
    },
  };
}

interface ControlBridge {
  readonly port: number;
  waitFor(role: string): Promise<void>;
  send(role: string, command: string): void;
  close(): Promise<void>;
}

async function listenLocalServer(server: Server): Promise<number> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      server.off("error", reject);
      resolve();
    });
  });
  const addr = server.address();
  if (addr === null || typeof addr === "string") {
    server.close();
    throw new Error("Control bridge did not bind to an IPv4 port");
  }
  return addr.port;
}

async function startControlBridge(): Promise<ControlBridge> {
  const socketsByRole = new Map<string, Socket>();
  const waiters = new Map<string, (() => void)[]>();
  const allSockets = new Set<Socket>();

  const registerRole = (role: string, socket: Socket): void => {
    socketsByRole.set(role, socket);
    const pending = waiters.get(role);
    if (pending === undefined) return;
    waiters.delete(role);
    for (const resolve of pending) resolve();
  };

  const server = createServer((socket) => {
    allSockets.add(socket);
    socket.on("close", () => {
      allSockets.delete(socket);
    });
    const rl = createInterface({ input: socket });
    rl.once("line", (line) => {
      const role = line.trim();
      if (role.length > 0) registerRole(role, socket);
      rl.close();
    });
  });

  const port = await listenLocalServer(server);
  return {
    port,
    waitFor(role: string): Promise<void> {
      if (socketsByRole.has(role)) return Promise.resolve();
      return new Promise<void>((resolve) => {
        const list = waiters.get(role) ?? [];
        list.push(resolve);
        waiters.set(role, list);
      });
    },
    send(role: string, command: string): void {
      const socket = socketsByRole.get(role);
      if (socket === undefined) {
        throw new Error(`Control socket for role ${role} is not connected`);
      }
      socket.write(`${command}\n`);
    },
    close(): Promise<void> {
      for (const socket of allSockets) socket.destroy();
      allSockets.clear();
      return new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
      });
    },
  };
}

function writeFakeHcBinary(
  dir: string,
  stateFile: string,
  controlPort: number,
): string {
  const binPath = join(dir, "fake-hc");
  const script = [
    "#!/usr/bin/env node",
    'import { createConnection } from "node:net";',
    'import { createInterface } from "node:readline";',
    'import { existsSync, readFileSync, writeFileSync } from "node:fs";',
    `const stateFile = ${JSON.stringify(stateFile)};`,
    `const controlPort = ${String(controlPort)};`,
    "const machine = { name: 'remote1', target: 'ssh', id: 'm-id-1', host: 'h1', session: 's1', version: '0.1.23', state: 'connected' };",
    "const writeMsg = (obj) => process.stdout.write(JSON.stringify(obj) + '\\n');",
    "function nextSubCount() {",
    "  const n = existsSync(stateFile) ? Number(readFileSync(stateFile, 'utf8')) + 1 : 1;",
    "  writeFileSync(stateFile, String(n), 'utf8');",
    "  return n;",
    "}",
    "function attachControl(role, onCommand) {",
    "  const ctl = createConnection({ host: '127.0.0.1', port: controlPort });",
    "  ctl.write(role + '\\n');",
    "  createInterface({ input: ctl }).on('line', (cmd) => onCommand(cmd.trim(), ctl));",
    "}",
    "let subscribed = false;",
    "createInterface({ input: process.stdin }).on('line', (line) => {",
    "  if (!line.trim() || subscribed) return;",
    "  const { id, method, params } = JSON.parse(line);",
    "  if (method === 'events.subscribe') {",
    "    subscribed = true;",
    "    const count = nextSubCount();",
    "    writeMsg({ jsonrpc: '2.0', id, result: { seq: count, terminals: [] } });",
    "    if (count === 1) {",
    "      attachControl('events:1', (cmd) => {",
    "        if (cmd === 'emit_missed') writeMsg({ jsonrpc: '2.0', method: 'missed', params: { seq: 2, terminals: [] } });",
    "        if (cmd === 'crash') process.exit(1);",
    "      });",
    "    }",
    "    return;",
    "  }",
    "  if (method === 'hello') { writeMsg({ jsonrpc: '2.0', id, result: { core: { id: 'local-core', name: 'local-host' } } }); return; }",
    "  if (method === 'terminal.list') { writeMsg({ jsonrpc: '2.0', id, result: { terminals: [], hidden_finished: 0, machines: [machine] } }); return; }",
    "  if (method === 'machine.list') { writeMsg({ jsonrpc: '2.0', id, result: { machines: [machine] } }); return; }",
    "  if (method === 'terminal.send') { writeMsg({ jsonrpc: '2.0', id, result: { started: true, status: 'working', turn: 1 } }); return; }",
    "  if (method === 'machine.exec') {",
    "    const slow = Array.isArray(params?.argv) && params.argv.includes('slow');",
    "    const reply = () => writeMsg({ jsonrpc: '2.0', id, result: { code: 0, signal: null, stdout: Buffer.from('ok').toString('base64'), stderr: '', truncated: false, timed_out: false, ms: 5 } });",
    "    if (!slow) { reply(); return; }",
    "    attachControl('exec_started', (cmd, ctl) => { if (cmd === 'release_exec') { reply(); ctl.end(); } });",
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

it("isolates slow remote machine.exec from main RPC channel and reconnects with snapshot alignment", async () => {
  const dir = makeTempDir("orca-fake-hc-");
  const bridge = await startControlBridge();
  const fakeHc = writeFakeHcBinary(dir, join(dir, "sub-count.txt"), bridge.port);
  const snapshots: HerdrSnapshotPayload[] = [];
  const missedSignal = createSignal();
  const reconnectedSignal = createSignal();
  const client = createHerdrClient({
    bin: fakeHc,
    reconnectInitialMs: 20,
    reconnectMaxMs: 100,
    heartbeatTimeoutMs: 10000,
    logger: createNoopLogger(),
  });

  try {
    await client.start({
      onSnapshot(snapshot) {
        snapshots.push(snapshot);
        if (snapshot.source === "missed") missedSignal.trigger();
        if (snapshot.source === "reconnect") reconnectedSignal.trigger();
      },
      onEvent() {
        // no-op
      },
    });

    await bridge.waitFor("events:1");
    bridge.send("events:1", "emit_missed");
    await missedSignal.promise;
    bridge.send("events:1", "crash");
    await reconnectedSignal.promise;
    expect(snapshots.map((s) => s.source)).toEqual(["initial", "missed", "reconnect"]);

    // Slow remote exec on dedicated connection must NOT block main RPC channel (#66)
    let slowFinished = false;
    const slowExec = client
      .execOnMachine({ machineName: "remote1", argv: ["git", "slow"], timeoutSeconds: 3 })
      .then((res) => {
        slowFinished = true;
        return res;
      });

    await bridge.waitFor("exec_started");
    const listRes = await client.listTerminals(true);
    const mainRpcFinishedFirst = !slowFinished;
    bridge.send("exec_started", "release_exec");
    const execRes = await slowExec;

    expect(listRes.machines).toHaveLength(1);
    expect(mainRpcFinishedFirst).toBe(true);
    expect(execRes.stdout.toString("utf8")).toBe("ok");
  } finally {
    await client.close();
    await bridge.close();
  }
});

it("denies terminal.send/run/keys on default openHerdrConnection and allows them on openHerdrDispatchConnection", async () => {
  const dir = makeTempDir("orca-conn-guard-");
  const bridge = await startControlBridge();
  const fakeHc = writeFakeHcBinary(dir, join(dir, "sub-count.txt"), bridge.port);
  const logger = createNoopLogger();
  const defaultConn = openHerdrConnection({ bin: fakeHc, label: "default-rpc", logger });
  const dispatchConn = openHerdrDispatchConnection({ bin: fakeHc, label: "dispatch", logger });
  try {
    await expect(
      defaultConn.call("terminal.send", { terminal: "t1", text: "hi" }, HerdrSendResultSchema, 2000),
    ).rejects.toThrow(HerdrDispatchDeniedError);
    await expect(
      defaultConn.call("terminal.run", { argv: ["claude"] }, z.unknown(), 2000),
    ).rejects.toThrow(HerdrDispatchDeniedError);
    await expect(
      defaultConn.call("terminal.keys", { terminal: "t1", keys: ["Enter"] }, z.unknown(), 2000),
    ).rejects.toThrow(HerdrDispatchDeniedError);

    const sent = await dispatchConn.call(
      "terminal.send",
      { terminal: "t1", text: "hi" },
      HerdrSendResultSchema,
      2000,
    );
    expect(sent).toEqual({ started: true, status: "working", turn: 1 });
  } finally {
    await Promise.all([defaultConn.close(), dispatchConn.close(), bridge.close()]);
  }
});
