import {
  assertRemoteExecCommandAllowed,
  callExecOnMachine,
} from "./herdr-actions.ts";
import type { HerdrConnection } from "./herdr-rpc-protocol.ts";
import type { HerdrExecResult, RemoteExecParams } from "./herdr-types.ts";
import type { ServerLogger } from "./logger.ts";

export interface HerdrRemoteExecPoolDeps {
  readonly openConnection: (
    label: string,
    onClose: (reason: string) => void,
  ) => HerdrConnection;
  readonly isStopped: () => boolean;
  readonly logger: ServerLogger;
}

export class HerdrRemoteExecPool {
  private readonly deps: HerdrRemoteExecPoolDeps;
  private readonly conns = new Map<string, HerdrConnection>();
  private readonly dedicatedConns = new Set<HerdrConnection>();

  constructor(deps: HerdrRemoteExecPoolDeps) {
    this.deps = deps;
  }

  private ensureConnection(
    connKey: string,
    machineCode?: string,
  ): HerdrConnection {
    const existing = this.conns.get(connKey);
    if (existing !== undefined && !existing.isClosed()) return existing;
    const logLabel = machineCode ?? "remote";
    const created = this.deps.openConnection(`exec:${logLabel}`, (reason) => {
      if (this.conns.get(connKey) === created) {
        this.conns.delete(connKey);
      }
      if (!this.deps.isStopped()) {
        this.deps.logger.debug("herdr_exec_connection_closed", {
          machineCode: logLabel,
          reason,
        });
      }
    });
    this.conns.set(connKey, created);
    return created;
  }

  private async execDedicated(params: RemoteExecParams): Promise<HerdrExecResult> {
    const logLabel = params.machineCode ?? "remote";
    const conn = this.deps.openConnection(`exec:${logLabel}`, (reason) => {
      this.dedicatedConns.delete(conn);
      if (!this.deps.isStopped()) {
        this.deps.logger.debug("herdr_exec_connection_closed", {
          machineCode: logLabel,
          reason,
        });
      }
    });
    this.dedicatedConns.add(conn);
    try {
      return await callExecOnMachine(conn, params);
    } finally {
      this.dedicatedConns.delete(conn);
      await conn.close();
    }
  }

  async exec(params: RemoteExecParams): Promise<HerdrExecResult> {
    assertRemoteExecCommandAllowed(params.argv);
    if (params.dedicated === true) {
      return this.execDedicated(params);
    }
    const connKey = params.onLocalCore === true ? "" : params.machineName;
    const conn = this.ensureConnection(connKey, params.machineCode);
    try {
      return await callExecOnMachine(conn, params);
    } catch (err: unknown) {
      if (this.conns.get(connKey) === conn) {
        this.conns.delete(connKey);
        await conn.close();
      }
      throw err;
    }
  }

  closeAll(): Promise<void>[] {
    const closings = [
      ...[...this.conns.values()].map((c) => c.close()),
      ...[...this.dedicatedConns.values()].map((c) => c.close()),
    ];
    this.conns.clear();
    this.dedicatedConns.clear();
    return closings;
  }
}
