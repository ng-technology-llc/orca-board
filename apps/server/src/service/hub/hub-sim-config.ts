export const DEFAULT_PR_SIM_SEEDS: readonly number[] = [
  20261207,
  20261208,
  20261209,
  20261210,
];

const DEFAULT_PR_BATCH_RUNS = 25;
const MAX_VITEST_BATCH_RUNS = 25;
export const DEFAULT_NIGHTLY_SIM_RUNS = 5_000;
const MAX_SIM_RUNS = 1_000_000;
export const INT32_MIN = -2_147_483_648;
export const INT32_MAX = 2_147_483_647;

interface HubSimBatch {
  readonly seed: number;
  readonly numRuns: number;
  readonly path?: string;
}

export type HubSimExecutionPlan =
  | {
      readonly kind: "default-pr";
      readonly batches: readonly HubSimBatch[];
    }
  | {
      readonly kind: "custom";
      readonly baseSeed: number;
      readonly totalRuns: number;
      readonly batches: readonly HubSimBatch[];
    }
  | {
      readonly kind: "replay";
      readonly seed: number;
      readonly path: string;
      readonly commandsReplayPath?: string;
      readonly numRuns: number;
    };

export interface HubSimNightlyReport {
  readonly ok: boolean;
  readonly seed: number;
  readonly requestedRuns: number;
  readonly executedRuns: number;
  readonly totalMidTxKills: number;
  readonly durationMs: number;
  readonly numShrinks: number;
  readonly counterexamplePath: string | null;
  readonly commandsReplayPath: string | null;
  readonly counterexample: string | null;
  readonly errorMessage: string | null;
  readonly reportMessage: string | null;
  readonly replayCommand: string;
}

const POSITIVE_INT_RE = /^[1-9]\d*$/u;
const SIGNED_INT_RE = /^-?\d+$/u;
const FC_PATH_RE = /^\d+(?::\d+)*$/u;
const FC_COMMANDS_REPLAY_PATH_RE = /^[A-Za-z0-9+/]*:[A-Za-z0-9+/]*$/u;
const REPLAY_PATH_COMMENT_RE = /\/\*replayPath="([A-Za-z0-9+/]*:[A-Za-z0-9+/]*)"\*\//u;

function readTrimmedEnv(
  env: Readonly<Record<string, string | undefined>>,
  key: string,
): string | null {
  const raw = env[key];
  if (raw === undefined) return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function parsePositiveSimRuns(raw: string, sourceName: string): number {
  if (!POSITIVE_INT_RE.test(raw)) {
    throw new Error(
      `${sourceName} must be a positive integer between 1 and ${String(MAX_SIM_RUNS)} (got "${raw}")`,
    );
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_SIM_RUNS) {
    throw new Error(
      `${sourceName} must be between 1 and ${String(MAX_SIM_RUNS)} (got "${raw}")`,
    );
  }
  return value;
}

export function parseInt32SimSeed(raw: string, sourceName: string): number {
  if (!SIGNED_INT_RE.test(raw)) {
    throw new Error(
      `${sourceName} must be a 32-bit signed integer between ${String(INT32_MIN)} and ${String(INT32_MAX)} (got "${raw}")`,
    );
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < INT32_MIN || value > INT32_MAX) {
    throw new Error(
      `${sourceName} must be a 32-bit signed integer between ${String(INT32_MIN)} and ${String(INT32_MAX)} (got "${raw}")`,
    );
  }
  return value;
}

export function parseFastCheckPath(raw: string, sourceName: string): string {
  if (!FC_PATH_RE.test(raw)) {
    throw new Error(
      `${sourceName} must be a colon-separated fast-check path such as "172:2:2" (got "${raw}")`,
    );
  }
  return raw;
}

export function parseCommandsReplayPath(raw: string, sourceName: string): string {
  if (!FC_COMMANDS_REPLAY_PATH_RE.test(raw)) {
    throw new Error(
      `${sourceName} must be a valid fast-check commands replayPath such as "t:B" (got "${raw}")`,
    );
  }
  return raw;
}

export function extractCommandsReplayPath(counterexample: string): string | null {
  const match = REPLAY_PATH_COMMENT_RE.exec(counterexample);
  return match?.[1] ?? null;
}

function buildSeededBatches(
  baseSeed: number,
  totalRuns: number,
): readonly HubSimBatch[] {
  const batches: HubSimBatch[] = [];
  let offset = 0;
  while (offset < totalRuns) {
    const numRuns = Math.min(MAX_VITEST_BATCH_RUNS, totalRuns - offset);
    batches.push({ seed: baseSeed, numRuns, path: String(offset) });
    offset += numRuns;
  }
  return batches;
}

export function parseHubSimEnvConfig(
  env: Readonly<Record<string, string | undefined>>,
): HubSimExecutionPlan {
  const rawRuns = readTrimmedEnv(env, "ORCA_HUB_SIM_RUNS");
  const rawSeed = readTrimmedEnv(env, "ORCA_HUB_SIM_SEED");
  const rawPath = readTrimmedEnv(env, "ORCA_HUB_SIM_PATH");
  const rawReplayPath = readTrimmedEnv(env, "ORCA_HUB_SIM_REPLAY_PATH");

  if (
    rawRuns === null &&
    rawSeed === null &&
    rawPath === null &&
    rawReplayPath === null
  ) {
    return {
      kind: "default-pr",
      batches: DEFAULT_PR_SIM_SEEDS.map((seed) => ({
        seed,
        numRuns: DEFAULT_PR_BATCH_RUNS,
      })),
    };
  }

  const parsedRuns =
    rawRuns !== null ? parsePositiveSimRuns(rawRuns, "ORCA_HUB_SIM_RUNS") : null;
  const parsedSeed =
    rawSeed !== null ? parseInt32SimSeed(rawSeed, "ORCA_HUB_SIM_SEED") : null;
  const parsedReplayPath =
    rawReplayPath !== null
      ? parseCommandsReplayPath(rawReplayPath, "ORCA_HUB_SIM_REPLAY_PATH")
      : undefined;

  if (rawPath !== null || parsedReplayPath !== undefined) {
    if (rawPath === null || parsedSeed === null) {
      throw new Error(
        "ORCA_HUB_SIM_PATH and ORCA_HUB_SIM_REPLAY_PATH require both ORCA_HUB_SIM_SEED and ORCA_HUB_SIM_PATH to replay deterministically",
      );
    }
    const path = parseFastCheckPath(rawPath, "ORCA_HUB_SIM_PATH");
    return {
      kind: "replay",
      seed: parsedSeed,
      path,
      ...(parsedReplayPath !== undefined
        ? { commandsReplayPath: parsedReplayPath }
        : {}),
      numRuns: parsedRuns ?? 1,
    };
  }

  const totalRuns =
    parsedRuns ?? DEFAULT_PR_SIM_SEEDS.length * DEFAULT_PR_BATCH_RUNS;
  const baseSeed = parsedSeed ?? DEFAULT_PR_SIM_SEEDS[0] ?? 20261207;
  return {
    kind: "custom",
    baseSeed,
    totalRuns,
    batches: buildSeededBatches(baseSeed, totalRuns),
  };
}

export function buildHubSimReplayCommand(params: {
  readonly seed: number;
  readonly counterexamplePath: string | null;
  readonly commandsReplayPath: string | null;
  readonly requestedRuns: number;
}): string {
  const testPath = "apps/server/src/service/hub/hub-simulation.test.ts";
  if (
    params.counterexamplePath !== null &&
    params.counterexamplePath.length > 0
  ) {
    const replayPart =
      params.commandsReplayPath !== null && params.commandsReplayPath.length > 0
        ? ` ORCA_HUB_SIM_REPLAY_PATH="${params.commandsReplayPath}"`
        : "";
    return `ORCA_HUB_SIM_SEED=${String(params.seed)} ORCA_HUB_SIM_PATH="${params.counterexamplePath}"${replayPart} pnpm exec vitest run ${testPath}`;
  }
  return `ORCA_HUB_SIM_SEED=${String(params.seed)} ORCA_HUB_SIM_RUNS=${String(params.requestedRuns)} pnpm exec vitest run ${testPath}`;
}
