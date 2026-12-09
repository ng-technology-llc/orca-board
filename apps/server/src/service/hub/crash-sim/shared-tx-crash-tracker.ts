export class SimulatedProcessKillError extends Error {
  readonly commitNumber: number;

  constructor(commitNumber: number, site: string) {
    super(`Simulated SIGKILL after commit #${String(commitNumber)} (${site})`);
    this.name = "SimulatedProcessKillError";
    this.commitNumber = commitNumber;
  }
}

export class CommitCrashController {
  private armedAfterCommits: number | null = null;
  private commitCounter = 0;
  private lastKillError: SimulatedProcessKillError | null = null;
  totalKillsTriggered = 0;

  armAfterCommits(n: number): void {
    this.commitCounter = 0;
    this.lastKillError = null;
    this.armedAfterCommits = Math.max(1, Math.floor(n));
  }

  disarm(): void {
    this.armedAfterCommits = null;
    this.commitCounter = 0;
  }

  consumeKillError(): SimulatedProcessKillError | null {
    const err = this.lastKillError;
    this.lastKillError = null;
    return err;
  }

  onCommit(site: string): void {
    if (this.armedAfterCommits === null) return;
    this.commitCounter += 1;
    if (this.commitCounter >= this.armedAfterCommits) {
      const hit = this.commitCounter;
      this.armedAfterCommits = null;
      this.commitCounter = 0;
      this.totalKillsTriggered += 1;
      const err = new SimulatedProcessKillError(hit, site);
      this.lastKillError = err;
      throw err;
    }
  }
}

export interface SharedTxCrashTrackerOptions {
  readonly onBeforeCommit?: (site: string) => number;
  readonly onCommitKilled?: (commitSeq: number) => void;
  readonly onTopLevelRollback?: () => void;
}

/**
 * Shared transaction-depth and top-level commit tracker across multiple storage ports
 * operating on a single SQLite connection.
 *
 * Writes recorded inside any enclosing `runSyncTx` (txDepth > 0) collapse into a single
 * atomic commit when the outermost transaction finishes; writes executed outside a
 * transaction (txDepth === 0) commit immediately and trigger any armed simulated kill.
 */
export class SharedTxCrashTracker {
  private readonly controller: CommitCrashController;
  private readonly options: SharedTxCrashTrackerOptions | undefined;
  private depth = 0;
  private commits = 0;

  constructor(controller: CommitCrashController, options?: SharedTxCrashTrackerOptions) {
    this.controller = controller;
    this.options = options;
  }

  get txDepth(): number {
    return this.depth;
  }

  get commitCount(): number {
    return this.commits;
  }

  recordWrite(site: string): void {
    if (this.depth === 0) {
      this.finishTopLevelCommit(site);
    }
  }

  runSyncTx<T>(runner: (work: () => T) => T, work: () => T): T {
    this.depth += 1;
    let result: T;
    try {
      result = runner(work);
    } catch (err: unknown) {
      if (this.depth === 1) this.options?.onTopLevelRollback?.();
      throw err;
    } finally {
      this.depth -= 1;
    }
    if (this.depth === 0) {
      this.finishTopLevelCommit("runSyncTx");
    }
    return result;
  }

  private finishTopLevelCommit(site: string): void {
    this.commits += 1;
    const commitSeq = this.options?.onBeforeCommit?.(site) ?? 0;
    try {
      this.controller.onCommit(site);
    } catch (err: unknown) {
      if (err instanceof SimulatedProcessKillError) {
        this.options?.onCommitKilled?.(commitSeq);
      }
      throw err;
    }
  }
}
