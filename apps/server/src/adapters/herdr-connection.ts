import { spawn, type ChildProcessByStdio } from "node:child_process";
import { createInterface, type Interface as ReadlineInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { parseJson } from "@orca-board/contract";
import { z } from "zod";
import type { ServerLogger } from "./logger.ts";
import { buildScrubbedSubprocessEnv } from "./paths.ts";

const JsonRpcErrorSchema = z.object({
  code: z.number().int(),
  message: z.string(),
  data: z.unknown().optional(),
});

const JsonRpcMessageSchema = z.object({
  jsonrpc: z.literal("2.0").optional(),
  id: z.union([z.number().int(), z.string()]).optional(),
  method: z.string().optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: JsonRpcErrorSchema.optional(),
});

type JsonRpcMessage = z.infer<typeof JsonRpcMessageSchema>;

const DISPATCH_RPC_METHODS = new Set<string>(["terminal.send", "terminal.run", "terminal.keys"]);

export class HerdrDispatchDeniedError extends Error {
  readonly method: string;
  constructor(method: string, reason?: string) {
    super(reason !== undefined ? `herdr dispatch method "${method}" denied: ${reason}` : `herdr dispatch method "${method}" is denied on non-dispatch connection`);
    this.name = "HerdrDispatchDeniedError";
    this.method = method;
  }
}

export function assertHerdrRpcMethodAllowed(method: string, allowDispatch: boolean): void {
  if (!allowDispatch && DISPATCH_RPC_METHODS.has(method)) throw new HerdrDispatchDeniedError(method);
}

export class HerdrRpcError extends Error {
  readonly code: number;
  readonly data: unknown;

  constructor(code: number, message: string, data: unknown) {
    super(`herdr-core RPC error (${String(code)}): ${message}`);
    this.name = "HerdrRpcError";
    this.code = code;
    this.data = data;
  }
}

export interface HerdrNotification {
  readonly method: string;
  readonly params: unknown;
}

export interface HerdrConnectionOptions {
  readonly bin: string;
  readonly args?: readonly string[];
  readonly label: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly logger: ServerLogger;
  readonly onNotification?: (notification: HerdrNotification) => void;
  readonly onClose?: (reason: string) => void;
}

interface PendingRequest {
  readonly resolve: (value: unknown) => void;
  readonly reject: (err: Error) => void;
  readonly timer: NodeJS.Timeout | null;
}

export interface HerdrConnection {
  call<T>(
    method: string,
    params: Record<string, unknown>,
    resultSchema: z.ZodType<T>,
    timeoutMs?: number,
  ): Promise<T>;
  isClosed(): boolean;
  close(): Promise<void>;
}

type ChildStdio = ChildProcessByStdio<Writable, Readable, Readable>;

type ParseLineOutcome =
  | { readonly ok: true; readonly message: JsonRpcMessage }
  | { readonly ok: false; readonly reason: string };

function parseIncomingLine(line: string): ParseLineOutcome {
  try { return { ok: true, message: parseJson(line, JsonRpcMessageSchema) }; }
  catch (err: unknown) { return { ok: false, reason: err instanceof Error ? err.message : String(err) }; }
}

function terminateHerdrChild(child: ChildStdio): Promise<void> {
  return new Promise((resolveDone) => {
    if (child.exitCode !== null || child.signalCode !== null) { resolveDone(); return; }
    const forceTimer = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); }, 1000);
    child.once("close", () => { clearTimeout(forceTimer); resolveDone(); });
    child.stdin.end();
    child.kill("SIGTERM");
  });
}

class HerdrConnectionImpl implements HerdrConnection {
  private readonly options: HerdrConnectionOptions;
  private readonly allowDispatch: boolean;
  private readonly child: ChildStdio;
  private readonly rl: ReadlineInterface;
  private readonly pending = new Map<number, PendingRequest>();
  private nextId = 1;
  private closed = false;
  private closeNotified = false;
  private queueTail: Promise<void> = Promise.resolve();

  constructor(options: HerdrConnectionOptions, allowDispatch: boolean) {
    this.options = options;
    this.allowDispatch = allowDispatch;
    this.child = spawn(options.bin, options.args ?? ["connect"], {
      stdio: ["pipe", "pipe", "pipe"],
      env: buildScrubbedSubprocessEnv(options.env ?? process.env),
    });
    this.rl = createInterface({ input: this.child.stdout });
    this.bindEvents();
  }

  private bindEvents(): void {
    this.rl.on("line", (line) => { this.handleStdoutLine(line); });
    this.child.stderr.on("data", (chunk: Buffer) => {
      const text = chunk.toString("utf8").trim();
      if (text.length > 0) this.options.logger.debug("herdr_connect_stderr", { label: this.options.label, text });
    });
    this.child.stdin.on("error", (err) => {
      this.options.logger.debug("herdr_connect_stdin_error", { label: this.options.label, error: err });
      this.markClosed(err.message);
    });
    this.child.on("error", (err) => {
      this.options.logger.warn("herdr_connect_spawn_error", { label: this.options.label, error: err });
      this.markClosed(err.message);
    });
    this.child.on("close", (code, signal) => { this.markClosed(`code=${String(code)} signal=${String(signal)}`); });
  }

  private handleStdoutLine(line: string): void {
    if (line.trim().length === 0) return;
    const parsed = parseIncomingLine(line);
    if (!parsed.ok) {
      this.options.logger.warn("herdr_rpc_malformed_line", { label: this.options.label, reason: parsed.reason });
      return;
    }
    const msg = parsed.message;
    if (msg.id !== undefined) this.handleResponse(msg);
    else if (msg.method !== undefined) this.options.onNotification?.({ method: msg.method, params: msg.params });
  }

  private handleResponse(msg: JsonRpcMessage): void {
    if (typeof msg.id !== "number") return;
    const entry = this.pending.get(msg.id);
    if (entry === undefined) return;
    this.pending.delete(msg.id);
    if (entry.timer !== null) clearTimeout(entry.timer);
    if (msg.error !== undefined) {
      entry.reject(new HerdrRpcError(msg.error.code, msg.error.message, msg.error.data));
      return;
    }
    entry.resolve(msg.result);
  }

  private rejectAllPending(reason: string): void {
    for (const [id, entry] of this.pending.entries()) {
      if (entry.timer !== null) {
        clearTimeout(entry.timer);
      }
      entry.reject(new Error(reason));
      this.pending.delete(id);
    }
  }

  private markClosed(reason: string): void {
    this.closed = true;
    this.rejectAllPending(
      `herdr connection (${this.options.label}) closed: ${reason}`,
    );
    if (!this.closeNotified) {
      this.closeNotified = true;
      this.options.onClose?.(reason);
    }
  }

  private sendSerialized<T>(
    method: string,
    params: Record<string, unknown>,
    resultSchema: z.ZodType<T>,
    timeoutMs: number | undefined,
  ): Promise<T> {
    if (this.closed) {
      return Promise.reject(
        new Error(`herdr connection (${this.options.label}) is closed`),
      );
    }
    const id = this.nextId;
    this.nextId += 1;
    const payload = JSON.stringify({ jsonrpc: "2.0", id, method, params });

    return new Promise<T>((resolveResult, rejectResult) => {
      const timer =
        timeoutMs !== undefined
          ? setTimeout(() => {
              this.pending.delete(id);
              rejectResult(
                new Error(
                  `herdr RPC timeout after ${String(timeoutMs)}ms on ${this.options.label}:${method}`,
                ),
              );
            }, timeoutMs)
          : null;

      this.pending.set(id, {
        timer,
        resolve(rawResult: unknown): void {
          const parsed = resultSchema.safeParse(rawResult);
          if (!parsed.success) {
            rejectResult(
              new Error(
                `Invalid herdr RPC result for ${method}: ${parsed.error.message}`,
              ),
            );
            return;
          }
          resolveResult(parsed.data);
        },
        reject: rejectResult,
      });

      this.child.stdin.write(`${payload}\n`, (writeErr) => {
        if (writeErr === null || writeErr === undefined) {
          return;
        }
        const entry = this.pending.get(id);
        if (entry !== undefined) {
          this.pending.delete(id);
          if (entry.timer !== null) {
            clearTimeout(entry.timer);
          }
          entry.reject(writeErr);
        }
      });
    });
  }

  call<T>(
    method: string,
    params: Record<string, unknown>,
    resultSchema: z.ZodType<T>,
    timeoutMs?: number,
  ): Promise<T> {
    if (!this.allowDispatch && DISPATCH_RPC_METHODS.has(method)) {
      return Promise.reject(new HerdrDispatchDeniedError(method));
    }
    const run = (): Promise<T> =>
      this.sendSerialized(method, params, resultSchema, timeoutMs);
    const nextPromise = this.queueTail.then(run, run);
    this.queueTail = nextPromise.then(
      () => undefined,
      (err: unknown) => {
        this.options.logger.debug("herdr_rpc_call_failed", {
          label: this.options.label,
          method,
          error: err,
        });
      },
    );
    return nextPromise;
  }

  isClosed(): boolean {
    return this.closed;
  }

  async close(): Promise<void> {
    if (!this.closed) {
      this.closed = true;
      this.rejectAllPending(
        `herdr connection (${this.options.label}) closed by caller`,
      );
    }
    this.rl.close();
    await terminateHerdrChild(this.child);
  }
}

export function openHerdrConnection(options: HerdrConnectionOptions): HerdrConnection {
  return new HerdrConnectionImpl(options, false);
}

export function openHerdrDispatchConnection(options: HerdrConnectionOptions): HerdrConnection {
  return new HerdrConnectionImpl(options, true);
}

export interface HerdrRawTransport {
  write(chunk: Buffer | string): void;
  close(): Promise<void>;
}

export interface HerdrRawTransportCallbacks {
  readonly onStdout: (chunk: Buffer) => void;
  readonly onStderr: (text: string) => void;
  readonly onDisconnect: (reason: string) => void;
}

export function openHerdrRawTransport(
  options: { readonly bin: string; readonly env?: Readonly<Record<string, string | undefined>> },
  callbacks: HerdrRawTransportCallbacks,
): HerdrRawTransport {
  const child = spawn(options.bin, ["connect"], { stdio: ["pipe", "pipe", "pipe"], env: buildScrubbedSubprocessEnv(options.env ?? process.env) });
  child.stdout.on("data", (chunk: Buffer) => { callbacks.onStdout(chunk); });
  child.stderr.on("data", (chunk: Buffer) => { const text = chunk.toString("utf8").trim(); if (text.length > 0) callbacks.onStderr(text); });
  child.stdin.on("error", (err) => { callbacks.onDisconnect(`stdin:${err.message}`); });
  child.on("error", (err) => { callbacks.onDisconnect(`spawn:${err.message}`); });
  child.on("close", (code, signal) => { callbacks.onDisconnect(`code=${String(code)} signal=${String(signal)}`); });
  return { write: (chunk) => { child.stdin.write(chunk); }, close: () => terminateHerdrChild(child) };
}
