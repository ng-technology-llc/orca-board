import type { AgentId } from "@orca-board/contract";

interface PendingActivity {
  lastEmittedAtMs: number;
  trailingValue: string | null | undefined;
  timer: NodeJS.Timeout | null;
}

export interface ActivityThrottler {
  schedule(agentId: AgentId, activity: string | null, immediate: boolean): void;
  cancel(agentId: AgentId): void;
  close(): void;
}

export interface ActivityThrottlerOptions {
  readonly throttleMs: number;
  readonly emit: (agentId: AgentId, activity: string | null) => void;
  readonly now?: () => number;
}

class ActivityThrottlerImpl implements ActivityThrottler {
  private readonly throttleMs: number;
  private readonly emit: (agentId: AgentId, activity: string | null) => void;
  private readonly now: () => number;
  private readonly states = new Map<AgentId, PendingActivity>();

  constructor(options: ActivityThrottlerOptions) {
    this.throttleMs = options.throttleMs;
    this.emit = options.emit;
    this.now = options.now ?? (() => Date.now());
  }

  schedule(agentId: AgentId, activity: string | null, immediate: boolean): void {
    const existing = this.states.get(agentId);
    if (immediate || this.throttleMs <= 0) {
      this.cancel(agentId);
      this.states.set(agentId, {
        lastEmittedAtMs: this.now(),
        trailingValue: undefined,
        timer: null,
      });
      this.emit(agentId, activity);
      return;
    }

    const currentMs = this.now();
    if (
      existing === undefined ||
      (existing.timer === null && currentMs - existing.lastEmittedAtMs >= this.throttleMs)
    ) {
      this.states.set(agentId, {
        lastEmittedAtMs: currentMs,
        trailingValue: undefined,
        timer: null,
      });
      this.emit(agentId, activity);
      return;
    }

    existing.trailingValue = activity;
    if (existing.timer !== null) {
      return;
    }
    const remainingMs = Math.max(
      1,
      this.throttleMs - (currentMs - existing.lastEmittedAtMs),
    );
    existing.timer = setTimeout(() => {
      existing.timer = null;
      if (existing.trailingValue !== undefined) {
        const value = existing.trailingValue;
        existing.trailingValue = undefined;
        existing.lastEmittedAtMs = this.now();
        this.emit(agentId, value);
      }
    }, remainingMs);
  }

  cancel(agentId: AgentId): void {
    const existing = this.states.get(agentId);
    if (existing !== undefined) {
      if (existing.timer !== null) {
        clearTimeout(existing.timer);
      }
      this.states.delete(agentId);
    }
  }

  close(): void {
    for (const state of this.states.values()) {
      if (state.timer !== null) {
        clearTimeout(state.timer);
      }
    }
    this.states.clear();
  }
}

export function createActivityThrottler(
  options: ActivityThrottlerOptions,
): ActivityThrottler {
  return new ActivityThrottlerImpl(options);
}
