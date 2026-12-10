import type { AgentId } from "@orca-board/contract";
import { extractHerdrRpcErrorKind } from "../adapters/herdr-actions.ts";
import type {
  HerdrClientPort,
  HerdrFactEvent,
  HerdrTerminal,
} from "../adapters/herdr-types.ts";
import type { ServerLogger } from "../adapters/logger.ts";
import { applyFactEventToTerminal, HERDR_SEEN_LABEL, parseHerdrSeenLabel } from "./board-helpers.ts";

export interface SyncSeenLabelInput {
  readonly agentId: AgentId;
  readonly hcAddress: string | undefined;
  readonly terminal: HerdrTerminal | undefined;
  readonly upToTurn: number | undefined;
}

/**
 * Propagates `agents.markRead` to herdr-core's `herdr.seen` terminal label
 * monotonically without blocking the caller or adding a retry queue.
 */
export class SeenLabelWriter {
  private readonly herdrClient: HerdrClientPort;
  private readonly logger: ServerLogger;
  /** Writes per address run in order, so one slow remote terminal never holds up another. */
  private readonly pendingByAddress = new Map<string, { readonly turn: number; readonly done: Promise<void> }>();
  /**
   * Latest known `herdr.seen` per address: what herdr-core last reported (recorded on
   * receipt, ahead of the board's work queue) or what was just written here, whose
   * `labels` echo may still be on its way.
   */
  private readonly seenByAddress = new Map<string, number | null>();
  private stopping = false;

  constructor(herdrClient: HerdrClientPort, logger: ServerLogger) {
    this.herdrClient = herdrClient;
    this.logger = logger;
  }

  observe(terminal: HerdrTerminal): void {
    this.seenByAddress.set(terminal.address, parseHerdrSeenLabel(terminal.labels));
  }

  observeEvent(event: HerdrFactEvent, terminals: ReadonlyMap<string, HerdrTerminal>): void {
    if (event.terminal === null || (event.type !== "labels" && event.type !== "created" && event.type !== "restarted")) return;
    const updated = applyFactEventToTerminal(terminals.get(event.terminal), event);
    if (updated !== null) this.observe(updated);
  }

  markStopping(): void {
    this.stopping = true;
  }

  async waitIdle(): Promise<void> {
    await Promise.all([...this.pendingByAddress.values()].map((pending) => pending.done));
  }

  syncOnMarkRead(input: SyncSeenLabelInput): void {
    const { agentId, hcAddress, terminal, upToTurn } = input;
    if (this.stopping || this.herdrClient.setTerminalLabels === undefined) {
      return;
    }
    if (hcAddress === undefined || terminal === undefined) {
      this.logger.warn("herdr_seen_label_write_failed", { agentId, reason: "terminal_unavailable" });
      return;
    }
    // Never past what the owner saw: a turn that finished after their click stays unseen.
    const targetTurn = Math.min(upToTurn ?? terminal.turn, terminal.turn);
    const pending = this.pendingByAddress.get(hcAddress);
    if (this.isCovered(hcAddress, targetTurn) || (pending !== undefined && pending.turn >= targetTurn)) {
      return;
    }
    const task = (): Promise<void> => this.writeOne(agentId, hcAddress, targetTurn);
    const done = (pending?.done ?? Promise.resolve()).then(task);
    const entry = { turn: targetTurn, done };
    this.pendingByAddress.set(hcAddress, entry);
    const release = (): void => {
      if (this.pendingByAddress.get(hcAddress) === entry) {
        this.pendingByAddress.delete(hcAddress);
      }
    };
    void done.then(release, release);
  }

  private isCovered(hcAddress: string, turn: number): boolean {
    const seen = this.seenByAddress.get(hcAddress) ?? null;
    return seen !== null && seen >= turn;
  }

  private async writeOne(
    agentId: AgentId,
    hcAddress: string,
    targetTurn: number,
  ): Promise<void> {
    try {
      // Checked again at send time: while this write waited its turn the label may have
      // grown, or a larger turn may have queued up behind it.
      const superseded = (this.pendingByAddress.get(hcAddress)?.turn ?? targetTurn) > targetTurn;
      if (this.stopping || superseded || this.isCovered(hcAddress, targetTurn) || this.herdrClient.setTerminalLabels === undefined) {
        return;
      }
      if (!this.herdrClient.isConnected()) {
        this.logWriteFailure(agentId, targetTurn, new Error("herdr client is disconnected"));
        return;
      }
      await this.herdrClient.setTerminalLabels({
        terminal: hcAddress,
        labels: { [HERDR_SEEN_LABEL]: String(targetTurn) },
      });
      this.seenByAddress.set(hcAddress, Math.max(this.seenByAddress.get(hcAddress) ?? 0, targetTurn));
    } catch (err: unknown) {
      // Shutdown closes the connection under any write still in flight.
      if (!this.stopping) this.logWriteFailure(agentId, targetTurn, err);
    }
  }

  private logWriteFailure(
    agentId: AgentId,
    seenTurn: number,
    err: unknown,
  ): void {
    const errorKind = extractHerdrRpcErrorKind(err);
    const reason =
      errorKind ?? (err instanceof Error ? err.message : "unknown_error");
    this.logger.warn("herdr_seen_label_write_failed", {
      agentId,
      seenTurn,
      reason,
    });
  }
}
