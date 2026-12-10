import { parseJson } from "@orca-board/contract";
import type { z } from "zod";
import {
  FramedAttachResultSchema,
  FramedHelloResultSchema,
  FramedRpcMessageSchema,
  HERDR_FRAME_CLOSE,
  HERDR_FRAME_CREDIT,
  HERDR_FRAME_DATA,
  HERDR_FRAME_RESIZE,
  HerdrFramedParser,
  decodeHerdrResizePayload,
  encodeHerdrCreditPayload,
  encodeHerdrFrame,
  parseHerdrCloseReason,
  type HerdrDecodedFrame,
} from "./herdr-framed-protocol.ts";
import type { HerdrAttachObserveParams, HerdrAttachSession, HerdrAttachStreamHandlers } from "./herdr-types.ts";
import type { ServerLogger } from "./logger.ts";

const RPC_CALL_TIMEOUT_MS = 10_000;
const DEFAULT_OBSERVE_COLS = 80;
const DEFAULT_OBSERVE_ROWS = 24;
const DEFAULT_OBSERVE_HISTORY = 500;
const MAX_EARLY_FRAMES_PER_CHANNEL = 512;

interface PendingFramedRpc {
  readonly resolve: (value: unknown) => void;
  readonly reject: (err: Error) => void;
  readonly timer: NodeJS.Timeout;
}

interface BufferedFrame {
  readonly kind: number;
  readonly payload: Buffer;
}

export interface FramedTransportHandle {
  write(chunk: Buffer | string): void;
  close(): Promise<void>;
}

interface FramedTransportCallbacks {
  readonly onStdout: (chunk: Buffer) => void;
  readonly onStderr: (text: string) => void;
  readonly onDisconnect: (reason: string) => void;
}

export interface HerdrFramedClientOptions {
  readonly openTransport: (callbacks: FramedTransportCallbacks) => FramedTransportHandle;
  readonly createRpcError: (code: number, message: string, data: unknown) => Error;
  readonly assertMethodAllowed: (method: string) => void;
  readonly logger: ServerLogger;
  readonly onClose?: (reason: string) => void;
}

export class HerdrFramedClient {
  private readonly options: HerdrFramedClientOptions;
  private readonly transport: FramedTransportHandle;
  private readonly parser: HerdrFramedParser;
  private readonly pending = new Map<number, PendingFramedRpc>();
  private readonly streams = new Map<number, HerdrAttachStreamHandlers>();
  private readonly earlyFrames = new Map<number, BufferedFrame[]>();
  private readonly closedChannels = new Set<number>();
  private readonly helloPromise: Promise<void>;
  private helloResolve: (() => void) | null = null;
  private helloReject: ((err: Error) => void) | null = null;
  private nextId = 1;
  private pendingAttachCount = 0;
  private closed = false;
  private closeNotified = false;

  constructor(options: HerdrFramedClientOptions) {
    this.options = options;
    this.helloPromise = new Promise<void>((resolve, reject) => {
      this.helloResolve = resolve;
      this.helloReject = reject;
    });
    this.helloPromise.catch((err: unknown) => {
      this.options.logger.debug("herdr_framed_hello_failed", { error: err });
    });
    this.parser = new HerdrFramedParser({
      onHelloLine: (line) => { this.handleHelloLine(line); },
      onFrame: (frame) => { this.handleFrame(frame); },
      onProtocolError: (reason) => { this.handleDisconnect(`protocol_error:${reason}`); },
    });
    this.transport = options.openTransport({
      onStdout: (chunk) => { this.parser.push(chunk); },
      onStderr: (text) => { this.options.logger.debug("herdr_framed_stderr", { text }); },
      onDisconnect: (reason) => { this.handleDisconnect(reason); },
    });
    this.transport.write(`${JSON.stringify({ jsonrpc: "2.0", id: 0, method: "hello", params: { framed: true } })}\n`);
  }

  private settleHello(err: Error | null): void {
    const resolve = this.helloResolve;
    const reject = this.helloReject;
    this.helloResolve = null;
    this.helloReject = null;
    if (err !== null) reject?.(err);
    else resolve?.();
  }

  private handleHelloLine(line: string): void {
    try {
      const msg = parseJson(line, FramedRpcMessageSchema);
      if (msg.error !== undefined) {
        this.settleHello(this.options.createRpcError(msg.error.code, msg.error.message, msg.error.data));
        this.handleDisconnect("hello_error");
        return;
      }
      const parsed = FramedHelloResultSchema.safeParse(msg.result);
      if (!parsed.success || parsed.data.framed !== true) {
        this.settleHello(new Error("herdr-core did not accept framed mode"));
        this.handleDisconnect("framed_rejected");
        return;
      }
      this.settleHello(null);
    } catch (err: unknown) {
      this.settleHello(err instanceof Error ? err : new Error(String(err)));
      this.handleDisconnect("hello_parse_error");
    }
  }

  private handleFrame(frame: HerdrDecodedFrame): void {
    if (frame.channel === 0 && frame.kind === HERDR_FRAME_DATA) {
      this.handleControlFrame(frame.payload);
      return;
    }
    const handlers = this.streams.get(frame.channel);
    if (handlers !== undefined) {
      this.deliverStreamFrame(frame.channel, handlers, frame.kind, frame.payload);
      return;
    }
    if (this.closedChannels.has(frame.channel)) {
      if (frame.kind === HERDR_FRAME_CLOSE) this.closedChannels.delete(frame.channel);
      return;
    }
    if (this.pendingAttachCount <= 0) return;
    let queue = this.earlyFrames.get(frame.channel);
    if (queue === undefined) {
      queue = [];
      this.earlyFrames.set(frame.channel, queue);
    }
    if (queue.length < MAX_EARLY_FRAMES_PER_CHANNEL) {
      queue.push({ kind: frame.kind, payload: frame.payload });
    }
  }

  private handleControlFrame(payload: Buffer): void {
    try {
      const msg = parseJson(payload.toString("utf8"), FramedRpcMessageSchema);
      if (typeof msg.id !== "number") return;
      const entry = this.pending.get(msg.id);
      if (entry === undefined) return;
      this.pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (msg.error !== undefined) {
        entry.reject(this.options.createRpcError(msg.error.code, msg.error.message, msg.error.data));
        return;
      }
      entry.resolve(msg.result);
    } catch (err: unknown) {
      this.options.logger.warn("herdr_framed_control_parse_failed", { error: err });
    }
  }

  private deliverStreamFrame(channel: number, handlers: HerdrAttachStreamHandlers, kind: number, payload: Buffer): void {
    if (kind === HERDR_FRAME_DATA) {
      handlers.onData(payload);
    } else if (kind === HERDR_FRAME_RESIZE) {
      const dims = decodeHerdrResizePayload(payload);
      if (dims !== null) handlers.onResize(dims.cols, dims.rows);
    } else if (kind === HERDR_FRAME_CLOSE) {
      this.streams.delete(channel);
      handlers.onClose(parseHerdrCloseReason(payload));
    }
  }

  private handleDisconnect(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.settleHello(new Error(`herdr framed connection closed before hello: ${reason}`));
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(`herdr framed connection closed: ${reason}`));
      this.pending.delete(id);
    }
    this.earlyFrames.clear();
    this.closedChannels.clear();
    for (const [channel, handlers] of [...this.streams.entries()]) {
      this.streams.delete(channel);
      handlers.onClose("disconnected");
    }
    if (!this.closeNotified) {
      this.closeNotified = true;
      this.options.onClose?.(reason);
    }
  }

  private sendFrame(channel: number, kind: number, payload: Buffer): void {
    if (!this.closed) this.transport.write(encodeHerdrFrame(channel, kind, payload));
  }

  private sendCredit(channel: number, bytes: number): void {
    if (bytes > 0 && !this.closed) this.sendFrame(channel, HERDR_FRAME_CREDIT, encodeHerdrCreditPayload(bytes));
  }

  private detachChannel(channel: number): void {
    this.streams.delete(channel);
    this.earlyFrames.delete(channel);
    this.closedChannels.add(channel);
    this.sendFrame(channel, HERDR_FRAME_CLOSE, Buffer.alloc(0));
  }

  private registerStream(channel: number, handlers: HerdrAttachStreamHandlers): void {
    if (this.closed) { handlers.onClose("disconnected"); return; }
    this.streams.set(channel, handlers);
    const early = this.earlyFrames.get(channel);
    if (early === undefined) return;
    this.earlyFrames.delete(channel);
    for (const frame of early) {
      if (!this.streams.has(channel)) break;
      this.deliverStreamFrame(channel, handlers, frame.kind, frame.payload);
    }
  }

  private releasePendingAttach(): void {
    this.pendingAttachCount = Math.max(0, this.pendingAttachCount - 1);
    if (this.pendingAttachCount === 0) this.earlyFrames.clear();
  }

  private async call<T>(method: string, params: Record<string, unknown>, schema: z.ZodType<T>): Promise<T> {
    this.options.assertMethodAllowed(method);
    await this.helloPromise;
    if (this.closed) throw new Error("herdr framed client is closed");
    const id = this.nextId;
    this.nextId += 1;
    const payload = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id, method, params }), "utf8");
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`herdr framed RPC timeout: ${method}`));
      }, RPC_CALL_TIMEOUT_MS);
      this.pending.set(id, {
        timer,
        resolve(raw: unknown): void {
          const parsed = schema.safeParse(raw);
          if (!parsed.success) { reject(new Error(`Invalid herdr framed RPC result for ${method}: ${parsed.error.message}`)); return; }
          resolve(parsed.data);
        },
        reject,
      });
      this.sendFrame(0, HERDR_FRAME_DATA, payload);
    });
  }

  async attachObserve(params: HerdrAttachObserveParams): Promise<HerdrAttachSession> {
    this.pendingAttachCount += 1;
    let attached: z.infer<typeof FramedAttachResultSchema>;
    try {
      attached = await this.call(
        "terminal.attach",
        { terminal: params.terminal, cols: DEFAULT_OBSERVE_COLS, rows: DEFAULT_OBSERVE_ROWS, history: params.history ?? DEFAULT_OBSERVE_HISTORY, observe: true, resize_notifications: true },
        FramedAttachResultSchema,
      );
    } catch (err: unknown) {
      this.releasePendingAttach();
      throw err;
    }
    let bound = false;
    let sessionClosed = false;
    let remoteClosed = false;
    const { channel } = attached;
    return {
      cols: attached.terminal.cols,
      rows: attached.terminal.rows,
      state: attached.terminal.state,
      bind: (handlers: HerdrAttachStreamHandlers): void => {
        if (bound || sessionClosed) return;
        bound = true;
        this.registerStream(channel, {
          onData: handlers.onData,
          onResize: handlers.onResize,
          onClose: (reason) => { remoteClosed = true; handlers.onClose(reason); },
        });
        this.releasePendingAttach();
      },
      sendCredit: (bytes: number): void => { if (!sessionClosed && !remoteClosed) this.sendCredit(channel, bytes); },
      close: (): void => {
        if (sessionClosed) return;
        sessionClosed = true;
        if (!bound) this.releasePendingAttach();
        if (!remoteClosed) this.detachChannel(channel);
      },
    };
  }

  isClosed(): boolean { return this.closed; }

  async close(): Promise<void> {
    this.handleDisconnect("caller_closed");
    await this.transport.close();
  }
}
