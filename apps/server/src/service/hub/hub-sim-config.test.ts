import { expect, it } from "vitest";
import {
  DEFAULT_NIGHTLY_SIM_RUNS,
  DEFAULT_PR_SIM_SEEDS,
  buildHubSimReplayCommand,
  parseHubSimEnvConfig,
} from "./hub-sim-config.ts";
import { parseNightlyCliOptions } from "./hub-sim-nightly.ts";
import { checkPropertySimulation } from "./hub-sim-runner.ts";

it("parseHubSimEnvConfig defaults to the exact PR 4x25 batch plan when env vars are unset", () => {
  const plan = parseHubSimEnvConfig({});
  expect(plan).toEqual({
    kind: "default-pr",
    batches: DEFAULT_PR_SIM_SEEDS.map((seed) => ({ seed, numRuns: 25 })),
  });
});

it("parseHubSimEnvConfig splits ORCA_HUB_SIM_RUNS into <=25-run batches with int32 seed rollover", () => {
  const plan = parseHubSimEnvConfig({
    ORCA_HUB_SIM_RUNS: "60",
    ORCA_HUB_SIM_SEED: "2147483647",
  });
  expect(plan).toEqual({
    kind: "custom",
    baseSeed: 2147483647,
    totalRuns: 60,
    batches: [
      { seed: 2147483647, numRuns: 25 },
      { seed: -2147483648, numRuns: 25 },
      { seed: -2147483647, numRuns: 10 },
    ],
  });
});

it("parseHubSimEnvConfig enters exact replay mode when seed, path, and replayPath are provided", () => {
  const plan = parseHubSimEnvConfig({
    ORCA_HUB_SIM_SEED: "20261207",
    ORCA_HUB_SIM_PATH: "172:2:2:9",
    ORCA_HUB_SIM_REPLAY_PATH: "t:B",
  });
  expect(plan).toEqual({
    kind: "replay",
    seed: 20261207,
    path: "172:2:2:9",
    commandsReplayPath: "t:B",
    numRuns: 1,
  });
});

it("parseHubSimEnvConfig rejects malformed runs, seeds, paths, and incomplete replay env", () => {
  expect(() => parseHubSimEnvConfig({ ORCA_HUB_SIM_RUNS: "0" })).toThrow(/ORCA_HUB_SIM_RUNS/u);
  expect(() => parseHubSimEnvConfig({ ORCA_HUB_SIM_RUNS: "abc" })).toThrow(/ORCA_HUB_SIM_RUNS/u);
  expect(() => parseHubSimEnvConfig({ ORCA_HUB_SIM_SEED: "2147483648" })).toThrow(/ORCA_HUB_SIM_SEED/u);
  expect(() => parseHubSimEnvConfig({ ORCA_HUB_SIM_PATH: "bad:path", ORCA_HUB_SIM_SEED: "1" })).toThrow(
    /ORCA_HUB_SIM_PATH/u,
  );
  expect(() => parseHubSimEnvConfig({ ORCA_HUB_SIM_PATH: "0:1" })).toThrow(/require both/u);
  expect(() => parseHubSimEnvConfig({ ORCA_HUB_SIM_REPLAY_PATH: "t:B", ORCA_HUB_SIM_SEED: "1" })).toThrow(
    /require both/u,
  );
});

it("parseNightlyCliOptions prefers CLI flags over env vars and falls back to seed generator", () => {
  const fromDefaults = parseNightlyCliOptions([], {}, () => 987654);
  expect(fromDefaults).toEqual({
    runs: DEFAULT_NIGHTLY_SIM_RUNS,
    seed: 987654,
  });

  const fromFlags = parseNightlyCliOptions(
    [
      "--runs",
      "2000",
      "--seed",
      "-42",
      "--path",
      "5:1",
      "--replay-path",
      "A:B",
      "--report-file",
      "report.json",
    ],
    { ORCA_HUB_SIM_RUNS: "100", ORCA_HUB_SIM_SEED: "99" },
  );
  expect(fromFlags).toEqual({
    runs: 2000,
    seed: -42,
    path: "5:1",
    commandsReplayPath: "A:B",
    reportFile: "report.json",
  });

  expect(() => parseNightlyCliOptions(["--unknown", "1"], {})).toThrow(/Unknown argument/u);
});

it("buildHubSimReplayCommand formats path+replayPath and runs-based replay commands", () => {
  expect(
    buildHubSimReplayCommand({
      seed: 20261207,
      counterexamplePath: "172:2:2",
      commandsReplayPath: "t:B",
      requestedRuns: 5000,
    }),
  ).toBe(
    'ORCA_HUB_SIM_SEED=20261207 ORCA_HUB_SIM_PATH="172:2:2" ORCA_HUB_SIM_REPLAY_PATH="t:B" pnpm exec vitest run apps/server/src/service/hub/hub-simulation.test.ts',
  );
  expect(
    buildHubSimReplayCommand({
      seed: -77,
      counterexamplePath: null,
      commandsReplayPath: null,
      requestedRuns: 3000,
    }),
  ).toBe(
    "ORCA_HUB_SIM_SEED=-77 ORCA_HUB_SIM_RUNS=3000 pnpm exec vitest run apps/server/src/service/hub/hub-simulation.test.ts",
  );
});

it("checkPropertySimulation captures structured failure and deterministically replays it in 1 run", async () => {
  const pass = await checkPropertySimulation({ numRuns: 3, seed: 20261207 });
  expect(pass.ok).toBe(true);
  expect(pass.seed).toBe(20261207);
  expect(pass.executedRuns).toBe(3);

  const fail = await checkPropertySimulation({
    numRuns: 20,
    seed: 20261207,
    testSabotage: { dropAllWakes: true },
  });
  expect(fail.ok).toBe(false);
  const failedSeed = fail.ok ? 0 : fail.seed;
  const failedPath = fail.ok ? "" : (fail.counterexamplePath ?? "");
  const failedReplayPath = fail.ok ? undefined : (fail.commandsReplayPath ?? undefined);
  const failedCounterexample = fail.ok ? "" : fail.counterexample;
  const failedError = fail.ok ? "" : fail.errorMessage;
  expect(failedSeed).toBe(20261207);
  expect(failedPath).toMatch(/^\d+(?::\d+)*$/u);
  expect(failedCounterexample).toContain("Sim");
  expect(failedError).toMatch(/INV3_STATE_WAKE_MISMATCH|INV4_EVENT_UNSETTLED/u);

  const replayed = await checkPropertySimulation({
    numRuns: 1,
    seed: failedSeed,
    path: failedPath,
    ...(failedReplayPath !== undefined ? { commandsReplayPath: failedReplayPath } : {}),
    endOnFailure: true,
    testSabotage: { dropAllWakes: true },
  });
  expect(replayed.ok).toBe(false);
  expect(replayed.executedRuns).toBe(1);
  expect(replayed.ok ? "" : replayed.errorMessage).toBe(failedError);
});
