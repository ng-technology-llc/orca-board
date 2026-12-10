import { assertRemoteExecCommandAllowed, callExecOnMachine, callInterruptTerminal, callPutTerminalFile, callReadTerminalScreen } from "./herdr-actions.ts";
import { HerdrRpcError, assertHerdrRpcMethodAllowed, openHerdrConnection, openHerdrRawTransport, type HerdrConnection, type HerdrConnectionOptions, type HerdrNotification } from "./herdr-connection.ts";
import { HerdrFramedClient } from "./herdr-framed-client.ts";
import {
  HerdrEventNotificationParamsSchema, HerdrHeartbeatNotificationParamsSchema,
  HerdrListResultSchema, HerdrMachineListResultSchema, HerdrMissedNotificationParamsSchema, HerdrSubscribeResultSchema,
  type HerdrAttachObserveParams, type HerdrAttachSession, type HerdrClientHandlers, type HerdrClientPort,
  type HerdrExecResult, type HerdrFactEvent, type HerdrInterruptParams, type HerdrInterruptResult,
  type HerdrListResult, type HerdrMachineView, type HerdrPutParams, type HerdrPutResult,
  type HerdrReadParams, type HerdrReadResult, type HerdrTerminal, type RemoteExecParams,
} from "./herdr-types.ts";
import type { ServerLogger } from "./logger.ts";

export interface HerdrClientOptions {
  readonly bin: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly reconnectInitialMs: number;
  readonly reconnectMaxMs: number;
  readonly heartbeatTimeoutMs: number;
  readonly logger: ServerLogger;
  readonly openConnection?: (opts: HerdrConnectionOptions) => HerdrConnection;
}

const RPC_CALL_TIMEOUT_MS = 10000;

type BufferedSyncItem =
  | { readonly kind: "event"; readonly fact: HerdrFactEvent }
  | { readonly kind: "missed"; readonly seq: number; readonly terminals: readonly HerdrTerminal[] };

class HerdrClientImpl implements HerdrClientPort {
  private readonly options: HerdrClientOptions;
  private readonly openConn: (opts: HerdrConnectionOptions) => HerdrConnection;
  private handlers: HerdrClientHandlers | null = null;
  private eventsConn: HerdrConnection | null = null;
  private rpcConn: HerdrConnection | null = null;
  private framedClient: HerdrFramedClient | null = null;
  private readonly remoteExecConns = new Map<string, HerdrConnection>();
  private stopped = false;
  private connected = false;
  private hasSyncedOnce = false;
  private syncingInitial = false;
  private bufferedSyncItems: BufferedSyncItem[] = [];
  private lastDispatchedSeq: number | null = null;
  private dispatchTail: Promise<void> = Promise.resolve();
  private reconnectTimer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private backoffMs: number;
  private generation = 0;

  constructor(options: HerdrClientOptions) {
    this.options = options;
    this.openConn = options.openConnection ?? openHerdrConnection;
    this.backoffMs = options.reconnectInitialMs;
  }

  private isStale(gen: number): boolean { return this.stopped || gen !== this.generation; }
  private isStaleSeq(seq: number): boolean { return this.lastDispatchedSeq !== null && seq <= this.lastDispatchedSeq; }

  private enqueueDispatch(gen: number, label: string, work: () => Promise<void> | void): Promise<void> {
    const next = this.dispatchTail.then(async () => {
      if (!this.isStale(gen)) await work();
    });
    this.dispatchTail = next.catch((err: unknown) => {
      this.options.logger.error("herdr_dispatch_failed", { label, error: err });
    });
    return this.dispatchTail;
  }

  private scheduleDispatch(gen: number, label: string, work: () => Promise<void> | void): void {
    this.enqueueDispatch(gen, label, work).catch((err: unknown) => {
      this.options.logger.error("herdr_dispatch_unhandled", { label, error: err });
    });
  }

  private setConnected(next: boolean): void {
    if (this.connected !== next) {
      this.connected = next;
      this.handlers?.onConnectionState?.(next);
    }
  }

  private clearTimers(): void {
    if (this.reconnectTimer !== null) { clearTimeout(this.reconnectTimer); this.reconnectTimer = null; }
    if (this.heartbeatTimer !== null) { clearTimeout(this.heartbeatTimer); this.heartbeatTimer = null; }
  }

  private resetHeartbeatWatchdog(gen: number): void {
    if (this.heartbeatTimer !== null) clearTimeout(this.heartbeatTimer);
    this.heartbeatTimer = setTimeout(() => {
      if (!this.isStale(gen)) {
        this.options.logger.warn("herdr_events_heartbeat_timeout", { timeoutMs: this.options.heartbeatTimeoutMs });
        this.scheduleReconnect("heartbeat_timeout");
      }
    }, this.options.heartbeatTimeoutMs);
  }

  private async dispatchFactEvent(gen: number, fact: HerdrFactEvent): Promise<void> {
    if (this.isStale(gen) || this.isStaleSeq(fact.seq)) return;
    await this.handlers?.onEvent(fact);
    this.lastDispatchedSeq = fact.seq;
  }

  private async dispatchMissedSnapshot(gen: number, seq: number, terminals: readonly HerdrTerminal[]): Promise<void> {
    if (this.isStale(gen) || this.isStaleSeq(seq)) return;
    let machines: readonly HerdrMachineView[] = [];
    try {
      machines = await this.listMachines();
    } catch (err: unknown) {
      this.options.logger.warn("herdr_missed_machine_list_failed", { error: err });
    }
    if (this.isStale(gen) || this.isStaleSeq(seq)) return;
    await this.handlers?.onSnapshot({ source: "missed", seq, terminals, machines });
    this.lastDispatchedSeq = seq;
  }

  private async replayBufferedSyncItems(gen: number, items: readonly BufferedSyncItem[]): Promise<void> {
    for (const item of items) {
      if (this.isStale(gen)) return;
      if (item.kind === "event") await this.dispatchFactEvent(gen, item.fact);
      else await this.dispatchMissedSnapshot(gen, item.seq, item.terminals);
    }
  }

  private handleNotification(notification: HerdrNotification, gen: number): void {
    if (this.isStale(gen)) return;
    this.resetHeartbeatWatchdog(gen);
    if (notification.method === "heartbeat") {
      HerdrHeartbeatNotificationParamsSchema.safeParse(notification.params);
      return;
    }
    if (notification.method === "missed") {
      const parsed = HerdrMissedNotificationParamsSchema.safeParse(notification.params);
      if (!parsed.success) {
        this.options.logger.warn("herdr_missed_invalid", { error: parsed.error.message });
        return;
      }
      if (this.syncingInitial) {
        this.bufferedSyncItems.push({ kind: "missed", seq: parsed.data.seq, terminals: parsed.data.terminals });
        return;
      }
      this.scheduleDispatch(gen, "missed", () => this.dispatchMissedSnapshot(gen, parsed.data.seq, parsed.data.terminals));
      return;
    }
    if (notification.method !== "event") return;
    const parsed = HerdrEventNotificationParamsSchema.safeParse(notification.params);
    if (!parsed.success) {
      this.options.logger.warn("herdr_event_invalid", { error: parsed.error.message });
      return;
    }
    const fact: HerdrFactEvent = { seq: parsed.data.seq, type: parsed.data.type, terminal: parsed.data.terminal ?? null, data: parsed.data.data };
    if (this.syncingInitial) {
      this.bufferedSyncItems.push({ kind: "event", fact });
      return;
    }
    this.scheduleDispatch(gen, fact.type, () => this.dispatchFactEvent(gen, fact));
  }

  private openLabeledConnection(label: string, extra: Pick<HerdrConnectionOptions, "onNotification" | "onClose">): HerdrConnection {
    return this.openConn({ bin: this.options.bin, label, ...(this.options.env !== undefined ? { env: this.options.env } : {}), logger: this.options.logger, ...extra });
  }

  private ensureRpcConnection(): HerdrConnection {
    if (this.rpcConn !== null && !this.rpcConn.isClosed()) return this.rpcConn;
    const created = this.openLabeledConnection("rpc", {
      onClose: (reason) => {
        if (this.rpcConn === created) this.rpcConn = null;
        if (!this.stopped) this.options.logger.warn("herdr_rpc_connection_closed", { reason });
      },
    });
    this.rpcConn = created;
    return created;
  }

  private ensureRemoteExecConnection(machineName: string, machineCode?: string): HerdrConnection {
    const existing = this.remoteExecConns.get(machineName);
    if (existing !== undefined && !existing.isClosed()) return existing;
    const logLabel = machineCode ?? "remote";
    const created = this.openLabeledConnection(`exec:${logLabel}`, {
      onClose: (reason) => {
        if (this.remoteExecConns.get(machineName) === created) this.remoteExecConns.delete(machineName);
        if (!this.stopped) this.options.logger.debug("herdr_exec_connection_closed", { machineCode: logLabel, reason });
      },
    });
    this.remoteExecConns.set(machineName, created);
    return created;
  }

  private async connectAndSync(gen: number): Promise<void> {
    if (this.eventsConn !== null) {
      const prev = this.eventsConn;
      this.eventsConn = null;
      await prev.close();
      if (this.isStale(gen)) return;
    }
    this.syncingInitial = true;
    this.bufferedSyncItems = [];
    this.ensureRpcConnection();
    const created = this.openLabeledConnection("events", {
      onNotification: (notification) => {
        this.handleNotification(notification, gen);
      },
      onClose: (reason) => {
        if (!this.isStale(gen)) {
          this.options.logger.warn("herdr_events_connection_closed", { reason });
          this.scheduleReconnect(reason);
        }
      },
    });
    this.eventsConn = created;

    const subResult = await created.call("events.subscribe", {}, HerdrSubscribeResultSchema, RPC_CALL_TIMEOUT_MS);
    if (this.isStale(gen)) return;
    this.resetHeartbeatWatchdog(gen);

    const listStartMs = Date.now();
    const listResult = await this.listTerminals(true);
    const listDurationMs = Date.now() - listStartMs;
    if (this.isStale(gen)) return;

    this.backoffMs = this.options.reconnectInitialMs;
    this.setConnected(true);
    const pending = this.bufferedSyncItems;
    this.bufferedSyncItems = [];
    this.syncingInitial = false;
    await this.enqueueDispatch(gen, "snapshot", async () => {
      const source = this.hasSyncedOnce ? "reconnect" : "initial";
      this.options.logger.info("herdr_connected", { source, seq: subResult.seq, terminalCount: subResult.terminals.length, machineCount: listResult.machines.length, listDurationMs });
      await this.handlers?.onSnapshot({ source, seq: subResult.seq, terminals: subResult.terminals, machines: listResult.machines, listDurationMs });
      this.hasSyncedOnce = true;
      this.lastDispatchedSeq = subResult.seq;
      await this.replayBufferedSyncItems(gen, pending);
    });
  }

  private scheduleReconnect(reason: string): void {
    if (this.stopped) return;
    this.syncingInitial = false;
    this.bufferedSyncItems = [];
    this.lastDispatchedSeq = null;
    this.setConnected(false);
    this.clearTimers();
    this.generation += 1;
    const gen = this.generation;
    const delayMs = this.backoffMs;
    this.backoffMs = Math.min(this.options.reconnectMaxMs, Math.max(delayMs * 2, delayMs));
    this.options.logger.info("herdr_reconnect_scheduled", { reason, delayMs });

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.isStale(gen)) return;
      void this.connectAndSync(gen).catch((err: unknown) => {
        this.options.logger.warn("herdr_reconnect_failed", { error: err });
        if (!this.isStale(gen)) this.scheduleReconnect("connect_failed");
      });
    }, delayMs);
  }

  async start(handlers: HerdrClientHandlers): Promise<void> {
    this.handlers = handlers;
    this.stopped = false;
    this.lastDispatchedSeq = null;
    this.generation += 1;
    const gen = this.generation;
    try {
      await this.connectAndSync(gen);
    } catch (err: unknown) {
      this.options.logger.warn("herdr_initial_connect_failed", { error: err });
      if (!this.isStale(gen)) this.scheduleReconnect("initial_connect_failed");
    }
  }

  async listTerminals(all = true): Promise<HerdrListResult> { return this.ensureRpcConnection().call("terminal.list", { all }, HerdrListResultSchema, RPC_CALL_TIMEOUT_MS); }
  async listMachines(): Promise<readonly HerdrMachineView[]> { return (await this.ensureRpcConnection().call("machine.list", {}, HerdrMachineListResultSchema, RPC_CALL_TIMEOUT_MS)).machines; }

  async execOnMachine(params: RemoteExecParams): Promise<HerdrExecResult> {
    assertRemoteExecCommandAllowed(params.argv);
    const conn = this.ensureRemoteExecConnection(params.machineName, params.machineCode);
    try {
      return await callExecOnMachine(conn, params);
    } catch (err: unknown) {
      if (this.remoteExecConns.get(params.machineName) === conn) {
        this.remoteExecConns.delete(params.machineName);
        await conn.close();
      }
      throw err;
    }
  }

  readTerminalScreen(params: HerdrReadParams): Promise<HerdrReadResult> { return callReadTerminalScreen(this.ensureRpcConnection(), params); }
  putTerminalFile(params: HerdrPutParams): Promise<HerdrPutResult> { return callPutTerminalFile((l) => this.openLabeledConnection(l, {}), params); }
  interruptTerminal(params: HerdrInterruptParams): Promise<HerdrInterruptResult> { return callInterruptTerminal((l) => this.openLabeledConnection(l, {}), params); }
  attachTerminalObserve(params: HerdrAttachObserveParams): Promise<HerdrAttachSession> {
    if (this.framedClient === null || this.framedClient.isClosed()) {
      const transportOpts = { bin: this.options.bin, ...(this.options.env !== undefined ? { env: this.options.env } : {}) };
      const created = new HerdrFramedClient({
        openTransport: (cbs) => openHerdrRawTransport(transportOpts, cbs),
        createRpcError: (code, msg, data) => new HerdrRpcError(code, msg, data),
        assertMethodAllowed: (method) => { assertHerdrRpcMethodAllowed(method, false); },
        logger: this.options.logger, onClose: () => { if (this.framedClient === created) this.framedClient = null; },
      });
      this.framedClient = created;
    }
    return this.framedClient.attachObserve(params);
  }
  isConnected(): boolean { return this.connected; }

  async close(): Promise<void> {
    this.stopped = true;
    this.generation += 1;
    this.lastDispatchedSeq = null;
    this.clearTimers();
    this.setConnected(false);
    const closings: Promise<void>[] = [...this.remoteExecConns.values()].map((c) => c.close());
    this.remoteExecConns.clear();
    if (this.eventsConn !== null) closings.push(this.eventsConn.close());
    if (this.rpcConn !== null) closings.push(this.rpcConn.close());
    if (this.framedClient !== null) closings.push(this.framedClient.close());
    this.eventsConn = null;
    this.rpcConn = null;
    this.framedClient = null;
    await Promise.all(closings);
  }
}

export function createHerdrClient(options: HerdrClientOptions): HerdrClientPort {
  return new HerdrClientImpl(options);
}
