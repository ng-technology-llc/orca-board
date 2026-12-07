import type { HerdrTerminal } from "../adapters/herdr-types.ts";
import { shouldDeferDuringStatusClear } from "./board-helpers.ts";

export interface StatusClearTracker {
  isClosed(): boolean;
  tryDeferEvent(
    eventType: string,
    terminal: HerdrTerminal,
    isRecognizedAgent: () => boolean,
  ): boolean;
  shouldDeferSnapshot(
    terminal: HerdrTerminal,
    isRecognizedAgent: () => boolean,
  ): boolean;
  cancel(address: string): void;
  close(): void;
}

export interface StatusClearTrackerOptions {
  readonly graceMs: number;
  readonly onExpire: (address: string) => void;
}

function isLiveClearedStatus(terminal: HerdrTerminal): boolean {
  return (
    terminal.state === "live" &&
    terminal.reported &&
    terminal.status === null
  );
}

class StatusClearTrackerImpl implements StatusClearTracker {
  private readonly graceMs: number;
  private readonly onExpire: (address: string) => void;
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private closed = false;

  constructor(options: StatusClearTrackerOptions) {
    this.graceMs = options.graceMs;
    this.onExpire = options.onExpire;
  }

  isClosed(): boolean {
    return this.closed;
  }

  private arm(address: string): void {
    if (this.closed || this.graceMs <= 0 || this.timers.has(address)) {
      return;
    }
    this.timers.set(
      address,
      setTimeout(() => {
        this.timers.delete(address);
        if (!this.closed) {
          this.onExpire(address);
        }
      }, this.graceMs),
    );
  }

  tryDeferEvent(
    eventType: string,
    terminal: HerdrTerminal,
    isRecognizedAgent: () => boolean,
  ): boolean {
    if (
      eventType === "status" &&
      this.graceMs > 0 &&
      isLiveClearedStatus(terminal) &&
      isRecognizedAgent()
    ) {
      this.arm(terminal.address);
      return true;
    }
    if (
      this.timers.has(terminal.address) &&
      shouldDeferDuringStatusClear(eventType, terminal) &&
      isRecognizedAgent()
    ) {
      return true;
    }
    this.cancel(terminal.address);
    return false;
  }

  shouldDeferSnapshot(
    terminal: HerdrTerminal,
    isRecognizedAgent: () => boolean,
  ): boolean {
    if (
      this.timers.has(terminal.address) &&
      isLiveClearedStatus(terminal) &&
      isRecognizedAgent()
    ) {
      return true;
    }
    this.cancel(terminal.address);
    return false;
  }

  cancel(address: string): void {
    const timer = this.timers.get(address);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.timers.delete(address);
    }
  }

  close(): void {
    this.closed = true;
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers.clear();
  }
}

export function createStatusClearTracker(
  options: StatusClearTrackerOptions,
): StatusClearTracker {
  return new StatusClearTrackerImpl(options);
}
