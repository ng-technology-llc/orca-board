import type { HerdrClientPort, HerdrTerminal } from "../adapters/herdr-types.ts";
import { ORCA_NAME_LABEL } from "./board-helpers.ts";

export class HerdrLabelWriterUnavailableError extends Error {
  constructor() {
    super("herdr client is unavailable");
    this.name = "HerdrLabelWriterUnavailableError";
  }
}

/**
 * Serializes `orca.name` terminal label writes per terminal address, following
 * `SeenLabelWriter` while propagating RPC failures to the rename caller.
 */
export class NameLabelWriter {
  private readonly herdrClient: HerdrClientPort;
  private readonly pendingByAddress = new Map<string, Promise<HerdrTerminal>>();
  private stopping = false;

  constructor(herdrClient: HerdrClientPort) {
    this.herdrClient = herdrClient;
  }

  markStopping(): void {
    this.stopping = true;
  }

  async waitIdle(): Promise<void> {
    await Promise.allSettled([...this.pendingByAddress.values()]);
  }

  writeName(hcAddress: string, nextName: string): Promise<HerdrTerminal> {
    const previous = this.pendingByAddress.get(hcAddress);
    const startWrite = (): Promise<HerdrTerminal> => this.executeWrite(hcAddress, nextName);
    const run = previous === undefined ? startWrite() : previous.then(startWrite, startWrite);
    const release = (): void => {
      if (this.pendingByAddress.get(hcAddress) === run) {
        this.pendingByAddress.delete(hcAddress);
      }
    };
    this.pendingByAddress.set(hcAddress, run);
    run.then(release, release);
    return run;
  }

  private executeWrite(hcAddress: string, nextName: string): Promise<HerdrTerminal> {
    if (
      this.stopping ||
      this.herdrClient.setTerminalLabels === undefined ||
      !this.herdrClient.isConnected()
    ) {
      return Promise.reject(new HerdrLabelWriterUnavailableError());
    }
    return this.herdrClient.setTerminalLabels({
      terminal: hcAddress,
      labels: { [ORCA_NAME_LABEL]: nextName },
    });
  }
}
