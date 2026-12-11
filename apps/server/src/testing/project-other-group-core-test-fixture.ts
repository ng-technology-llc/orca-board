import { execFile } from "node:child_process";
import { chmodSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { join } from "node:path";
import { parseJson } from "@orca-board/contract";
import { z } from "zod";
import { fakeHcExecWireResult } from "../adapters/herdr-exec-test-fixture.ts";

// A fake herdr-core for the "terminals outside any repo" tests (#434). It runs in the test process and
// speaks newline JSON-RPC over loopback TCP; the `hc` binary the backend spawns is a tiny relay script.
// Terminal records carry `parent`, `cwd` and a foreground process, so the backend sees what real hc reports.
// A remote machine's file system is simulated by plain local folders: `machine.exec` runs the command in
// the requested folder on this computer while the machine is connected, and fails like hc while it is not.

/** One terminal as herdr-core holds it. `address` may carry a machine prefix (`box2/t1`). */
export interface CoreTerminalSpec {
  readonly address: string;
  readonly name: string;
  readonly kind: "claude" | "shell";
  readonly cwd: string;
  readonly parent: string | null;
  /** herdr-core labels on the terminal (e.g. `group`, `role`); none when left out. */
  readonly labels?: Readonly<Record<string, string>>;
  /** Set for an AI whose process died (non-zero exit): the backend keeps it as a crashed AI. */
  readonly crashedAtMs?: number;
  /** What a live AI reports (`blocked` = waiting on the owner); `idle` when left out. */
  readonly reportedState?: "idle" | "working" | "blocked";
}

export type CoreMachineState = "connected" | "unreachable";

interface HeldTerminal {
  readonly spec: CoreTerminalSpec;
  readonly index: number;
  cwd: string;
}

interface CoreConn {
  readonly socket: Socket;
  pending: string;
  subscribed: boolean;
}

type Answer =
  | { readonly result: unknown }
  | { readonly error: { readonly code: number; readonly message: string; readonly data: { readonly kind: string } } };

const CREATED_MS = Date.parse("2026-12-10T08:00:00.000Z");
const RpcRequestSchema = z.object({
  id: z.union([z.number(), z.string()]).optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
});
const ExecParamsSchema = z.object({ on: z.string(), argv: z.array(z.string()).min(1), cwd: z.string().optional() });

const fail = (code: number, kind: string): Answer => ({ error: { code, message: kind, data: { kind } } });

function machineView(name: string, state: CoreMachineState): Record<string, unknown> {
  return { name, target: "ssh", id: `${name}-core-id`, host: `${name}.invalid`, session: `${name}-session`, version: "0.1.23", state };
}

function foreground(held: HeldTerminal): Record<string, unknown> | null {
  if (held.spec.crashedAtMs !== undefined) return null;
  const program = held.spec.kind === "claude" ? "claude" : "bash";
  return { pid: 4_000 + held.index, name: program, argv: [program], cwd: held.cwd };
}

function toRecord(held: HeldTerminal): Record<string, unknown> {
  const { spec } = held;
  const base = {
    address: spec.address, name: spec.name, parent: spec.parent, labels: { ...spec.labels }, cwd: held.cwd,
    created_ms: CREATED_MS + held.index * 1_000, title: "", pid: 3_000 + held.index, foreground: foreground(held),
  };
  if (spec.kind === "shell") {
    return { ...base, state: "live", argv: ["bash"], turn: 0, reported: false, status: null, status_ms: null };
  }
  if (spec.crashedAtMs !== undefined) {
    return {
      ...base, state: "finished", argv: ["claude"], turn: 1, reported: true, status: null, status_ms: null,
      finished_ms: spec.crashedAtMs, exit_code: 1, signal: null, reason: "exited",
    };
  }
  return {
    ...base, state: "live", argv: ["claude"], turn: 1, reported: true,
    status: { state: spec.reportedState ?? "idle", app: "claude-code" }, status_ms: CREATED_MS + held.index * 1_000 + 60_000,
  };
}

function runLocally(argv: readonly string[], cwd: string | undefined): Promise<Answer> {
  const [program, ...args] = argv;
  return new Promise((resolve) => {
    execFile(program ?? "false", args, { cwd, timeout: 3_000, encoding: "buffer" }, (err, stdout, stderr) => {
      const code = err === null ? 0 : typeof err.code === "number" ? err.code : 127;
      resolve({ result: fakeHcExecWireResult({ code, stdout, stderr }) });
    });
  });
}

export class FakeOtherGroupCore {
  port = 0;
  /** How many `machine.list` / `terminal.list` answers (both carry machine states) the core has sent so far. */
  machineStatesServed = 0;
  private readonly terminals = new Map<string, HeldTerminal>();
  private readonly machines = new Map<string, CoreMachineState>();
  private readonly conns = new Set<CoreConn>();
  private readonly server: Server;
  private nextIndex = 0;
  private seq = 1;

  private constructor(specs: readonly CoreTerminalSpec[], machines: Readonly<Record<string, CoreMachineState>>) {
    for (const spec of specs) this.hold(spec);
    for (const [name, state] of Object.entries(machines)) this.machines.set(name, state);
    this.server = createServer((socket) => { this.accept(socket); });
  }

  static async start(specs: readonly CoreTerminalSpec[], machines: Readonly<Record<string, CoreMachineState>>): Promise<FakeOtherGroupCore> {
    const core = new FakeOtherGroupCore(specs, machines);
    await new Promise<void>((resolve) => core.server.listen(0, "127.0.0.1", resolve));
    const addr = core.server.address();
    if (addr === null || typeof addr === "string") throw new Error("fake herdr-core did not bind a TCP port");
    core.port = addr.port;
    return core;
  }

  /** Writes the `hc` relay the backend runs (`ORCA_HC_BIN`): stdin/stdout piped to this fake core. */
  writeRelay(dir: string): string {
    const path = join(dir, "hc-relay");
    writeFileSync(path, [
      "#!/usr/bin/env node",
      'import { connect } from "node:net";',
      `const core = connect({ host: "127.0.0.1", port: ${String(this.port)} });`,
      "process.stdin.pipe(core).pipe(process.stdout);",
      "core.on('close', () => process.exit(0));",
      "core.on('error', () => process.exit(1));",
    ].join("\n") + "\n", { encoding: "utf8", mode: 0o755 });
    chmodSync(path, 0o755);
    return path;
  }

  /** A new terminal appears (subscribers get a `created` event). */
  add(spec: CoreTerminalSpec): void {
    const held = this.hold(spec);
    this.emit("created", spec.address, toRecord(held));
  }

  /** Puts a terminal into the core's list without telling subscribers (they see it on the next list or subscribe). */
  addQuietly(spec: CoreTerminalSpec): void {
    this.hold(spec);
  }

  /** The terminal's foreground process is now in `cwd` (e.g. the shell ran `cd`): subscribers get a `foreground` event. */
  moveTo(address: string, cwd: string): void {
    const held = this.terminals.get(address);
    if (held === undefined) throw new Error(`fake herdr-core has no terminal ${address}`);
    held.cwd = cwd;
    this.emit("foreground", address, foreground(held));
  }

  /** The terminal is gone from herdr-core: subscribers get a `removed` event. */
  remove(address: string): void {
    if (!this.terminals.delete(address)) throw new Error(`fake herdr-core has no terminal ${address}`);
    this.emit("removed", address, {});
  }

  setMachineState(name: string, state: CoreMachineState): void {
    if (!this.machines.has(name)) throw new Error(`fake herdr-core has no machine ${name}`);
    this.machines.set(name, state);
  }

  /** Drops every client connection, as when herdr-core restarts; the backend reconnects and subscribes again. */
  dropClients(): void {
    for (const conn of this.conns) conn.socket.destroy();
  }

  async close(): Promise<void> {
    this.dropClients();
    await new Promise<void>((resolve) => { this.server.close(() => { resolve(); }); });
  }

  private hold(spec: CoreTerminalSpec): HeldTerminal {
    const held: HeldTerminal = { spec, index: this.nextIndex, cwd: spec.cwd };
    this.nextIndex += 1;
    this.terminals.set(spec.address, held);
    return held;
  }

  private records(): Record<string, unknown>[] {
    return [...this.terminals.values()].map(toRecord);
  }

  private machineViews(): Record<string, unknown>[] {
    this.machineStatesServed += 1;
    return [...this.machines.entries()].map(([name, state]) => machineView(name, state));
  }

  private accept(socket: Socket): void {
    const conn: CoreConn = { socket, pending: "", subscribed: false };
    this.conns.add(conn);
    socket.setEncoding("utf8");
    socket.on("data", (chunk: string) => { this.onData(conn, chunk); });
    socket.on("error", () => { socket.destroy(); });
    socket.on("close", () => { this.conns.delete(conn); });
  }

  private onData(conn: CoreConn, chunk: string): void {
    conn.pending += chunk;
    for (let end = conn.pending.indexOf("\n"); end >= 0; end = conn.pending.indexOf("\n")) {
      const line = conn.pending.slice(0, end).trim();
      conn.pending = conn.pending.slice(end + 1);
      if (line.length > 0) {
        this.handle(conn, line).catch((err: unknown) => { conn.socket.destroy(err instanceof Error ? err : new Error(String(err))); });
      }
    }
  }

  private async handle(conn: CoreConn, line: string): Promise<void> {
    const req = parseJson(line, RpcRequestSchema);
    const answer = await this.answer(conn, req.method, req.params ?? {});
    if (req.id === undefined || conn.socket.destroyed) return;
    const body = "error" in answer ? { jsonrpc: "2.0", id: req.id, error: answer.error } : { jsonrpc: "2.0", id: req.id, result: answer.result };
    conn.socket.write(`${JSON.stringify(body)}\n`);
  }

  private answer(conn: CoreConn, method: string, params: Readonly<Record<string, unknown>>): Answer | Promise<Answer> {
    switch (method) {
      case "hello": return { result: { core: { id: "other-group-core-id", name: "other-group-core" }, version: "0.1.23" } };
      case "events.subscribe":
        conn.subscribed = true;
        return { result: { seq: this.seq, terminals: this.records(), channel: null } };
      case "terminal.list": return { result: { terminals: this.records(), hidden_finished: 0, machines: this.machineViews() } };
      case "machine.list": return { result: { machines: this.machineViews() } };
      case "terminal.get": {
        const held = typeof params["terminal"] === "string" ? this.terminals.get(params["terminal"]) : undefined;
        return held === undefined ? fail(-32000, "not_found") : { result: toRecord(held) };
      }
      case "machine.exec": return this.exec(params);
      default: return fail(-32601, "method_not_found");
    }
  }

  private exec(params: Readonly<Record<string, unknown>>): Answer | Promise<Answer> {
    const parsed = ExecParamsSchema.safeParse(params);
    if (!parsed.success) return fail(-32602, "invalid_params");
    const state = this.machines.get(parsed.data.on);
    if (state === undefined) return fail(-32000, "not_found");
    if (state !== "connected") return fail(-32000, "unreachable");
    return runLocally(parsed.data.argv, parsed.data.cwd);
  }

  private emit(type: string, terminal: string, data: unknown): void {
    this.seq += 1;
    const line = JSON.stringify({ jsonrpc: "2.0", method: "event", params: { seq: this.seq, type, terminal, data } });
    for (const conn of this.conns) if (conn.subscribed && !conn.socket.destroyed) conn.socket.write(`${line}\n`);
  }
}
