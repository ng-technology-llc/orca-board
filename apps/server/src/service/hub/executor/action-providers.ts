import type { ServerLogger } from "../../../adapters/logger.ts";
import { isSimulatedKillError } from "../hub-executor-actions.ts";

/**
 * Pluggable persistent action provider multiplexed onto HubExecutor's single timer
 * and guarded by the hub reconcile gate, waitForIdle tracking, and simulated-kill propagation.
 */
export interface HubExecutorActionProvider {
  getEarliestDueIso(): string | null;
  runDueActions(): Promise<void>;
}

/**
 * Picks the earliest valid ISO timestamp across the hub's own wakeup schedule
 * and every registered external action provider.
 */
export function selectEarliestDueIso(
  hubDueIso: string | null,
  providers: readonly HubExecutorActionProvider[],
): string | null {
  let earliestIso: string | null = null;
  let earliestMs = Number.POSITIVE_INFINITY;
  const consider = (iso: string | null): void => {
    if (iso === null) return;
    const ms = Date.parse(iso);
    if (Number.isNaN(ms) || ms >= earliestMs) return;
    earliestMs = ms;
    earliestIso = iso;
  };
  consider(hubDueIso);
  for (const provider of providers) {
    consider(provider.getEarliestDueIso());
  }
  return earliestIso;
}

export interface RunDueActionProvidersParams {
  readonly providers: readonly HubExecutorActionProvider[];
  readonly inFlight: Set<HubExecutorActionProvider>;
  readonly nowMs: number;
  readonly isStopped: () => boolean;
  readonly isGateOpen: () => boolean;
  readonly trackTask: <T>(promise: Promise<T>) => Promise<T>;
  readonly logger: ServerLogger;
}

function isProviderDue(
  provider: HubExecutorActionProvider,
  inFlight: ReadonlySet<HubExecutorActionProvider>,
  nowMs: number,
): boolean {
  if (inFlight.has(provider)) return false;
  const dueIso = provider.getEarliestDueIso();
  if (dueIso === null) return false;
  const dueMs = Date.parse(dueIso);
  return !Number.isNaN(dueMs) && dueMs <= nowMs;
}

/**
 * Executes every external action provider whose earliest due time has arrived,
 * skipping execution while stopped or reconciling, tracking in-flight tasks for waitForIdle(),
 * and propagating SimulatedProcessKillError without swallowing it.
 */
export async function runDueActionProviders(params: RunDueActionProvidersParams): Promise<void> {
  if (params.providers.length === 0 || params.isStopped() || !params.isGateOpen()) return;
  const dueProviders = params.providers.filter((provider) =>
    isProviderDue(provider, params.inFlight, params.nowMs),
  );
  if (dueProviders.length === 0) return;

  const settled = await Promise.allSettled(
    dueProviders.map((provider) =>
      params.trackTask((async () => {
        if (params.isStopped() || !params.isGateOpen()) return;
        params.inFlight.add(provider);
        try {
          await provider.runDueActions();
        } finally {
          params.inFlight.delete(provider);
        }
      })()),
    ),
  );

  let killError: Error | null = null;
  for (const res of settled) {
    if (res.status !== "rejected") continue;
    if (res.reason instanceof Error && isSimulatedKillError(res.reason)) {
      killError ??= res.reason;
      continue;
    }
    params.logger.error("hub_executor_action_provider_failed", { error: res.reason });
  }
  if (killError !== null) throw killError;
}
