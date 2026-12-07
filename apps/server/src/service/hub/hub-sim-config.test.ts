import { expect, it } from "vitest";
import {
  DEFAULT_NIGHTLY_SIM_RUNS,
  DEFAULT_PR_SIM_SEEDS,
  buildHubSimReplayCommand,
  extractCommandsReplayPath,
  parseCommandsReplayPath,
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

it("parseHubSimEnvConfig splits ORCA_HUB_SIM_RUNS into <=25-run offset batches on the same seed", () => {
  const plan = parseHubSimEnvConfig({
    ORCA_HUB_SIM_RUNS: "60",
    ORCA_HUB_SIM_SEED: "36",
  });
  expect(plan).toEqual({
    kind: "custom",
    baseSeed: 36,
    totalRuns: 60,
    batches: [
      { seed: 36, numRuns: 25, path: "0" },
      { seed: 36, numRuns: 25, path: "25" },
      { seed: 36, numRuns: 10, path: "50" },
    ],
  });
});

it("parseHubSimEnvConfig and replayPath helpers support fast-check Base64 + and / characters", () => {
  expect(extractCommandsReplayPath('[SimEvent(...) /*replayPath="/C:D"*/]')).toBe("/C:D");
  expect(extractCommandsReplayPath('[SimEvent(...) /*replayPath="+A/B:c+9/"*/]')).toBe("+A/B:c+9/");
  expect(extractCommandsReplayPath('[SimEvent(...) /*replayPath=":"*/]')).toBe(":");
  expect(parseCommandsReplayPath("/C:D", "test")).toBe("/C:D");
  expect(parseCommandsReplayPath("+A/B:c+9/", "test")).toBe("+A/B:c+9/");
  expect(parseCommandsReplayPath(":", "test")).toBe(":");

  const plan = parseHubSimEnvConfig({
    ORCA_HUB_SIM_SEED: "102",
    ORCA_HUB_SIM_PATH: "199:3:2:10",
    ORCA_HUB_SIM_REPLAY_PATH: "/H:D+1",
  });
  expect(plan).toEqual({
    kind: "replay",
    seed: 102,
    path: "199:3:2:10",
    commandsReplayPath: "/H:D+1",
    numRuns: 1,
  });
});

it("parseHubSimEnvConfig rejects malformed runs, seeds, paths, replayPaths, and incomplete replay env", () => {
  expect(() => parseHubSimEnvConfig({ ORCA_HUB_SIM_RUNS: "0" })).toThrow(/ORCA_HUB_SIM_RUNS/u);
  expect(() => parseHubSimEnvConfig({ ORCA_HUB_SIM_RUNS: "abc" })).toThrow(/ORCA_HUB_SIM_RUNS/u);
  expect(() => parseHubSimEnvConfig({ ORCA_HUB_SIM_SEED: "2147483648" })).toThrow(/ORCA_HUB_SIM_SEED/u);
  expect(() => parseHubSimEnvConfig({ ORCA_HUB_SIM_PATH: "bad:path", ORCA_HUB_SIM_SEED: "1" })).toThrow(
    /ORCA_HUB_SIM_PATH/u,
  );
  expect(() => parseCommandsReplayPath("no-colon", "test")).toThrow(/replayPath/u);
  expect(() => parseCommandsReplayPath("bad_char:D", "test")).toThrow(/replayPath/u);
  expect(() => parseHubSimEnvConfig({ ORCA_HUB_SIM_PATH: "0:1" })).toThrow(/require both/u);
  expect(() => parseHubSimEnvConfig({ ORCA_HUB_SIM_REPLAY_PATH: "/C:D", ORCA_HUB_SIM_SEED: "1" })).toThrow(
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
      "/C:+B",
      "--report-file",
      "report.json",
    ],
    { ORCA_HUB_SIM_RUNS: "100", ORCA_HUB_SIM_SEED: "99" },
  );
  expect(fromFlags).toEqual({
    runs: 2000,
    seed: -42,
    path: "5:1",
    commandsReplayPath: "/C:+B",
    reportFile: "report.json",
  });

  expect(() => parseNightlyCliOptions(["--unknown", "1"], {})).toThrow(/Unknown argument/u);
});

it("buildHubSimReplayCommand formats path+replayPath and runs-based replay commands", () => {
  expect(
    buildHubSimReplayCommand({
      seed: 102,
      counterexamplePath: "199:3:2",
      commandsReplayPath: "/H:D",
      requestedRuns: 5000,
    }),
  ).toBe(
    'ORCA_HUB_SIM_SEED=102 ORCA_HUB_SIM_PATH="199:3:2" ORCA_HUB_SIM_REPLAY_PATH="/H:D" pnpm exec vitest run apps/server/src/service/hub/hub-simulation.test.ts',
  );
  expect(
    buildHubSimReplayCommand({
      seed: 36,
      counterexamplePath: null,
      commandsReplayPath: null,
      requestedRuns: 60,
    }),
  ).toBe(
    "ORCA_HUB_SIM_SEED=36 ORCA_HUB_SIM_RUNS=60 pnpm exec vitest run apps/server/src/service/hub/hub-simulation.test.ts",
  );
});

it("checkPropertySimulation captures structured pass and replays Base64 / replayPath in 1 run", async () => {
  const pass = await checkPropertySimulation({ numRuns: 2, seed: 20261207 });
  expect(pass.ok).toBe(true);
  expect(pass.seed).toBe(20261207);
  expect(pass.executedRuns).toBe(2);

  // Known shrunk counterexample for seed=35 under uncoalescedWakes sabotage (replayPath="/F:D").
  // Replaying with endOnFailure avoids ~100 shrink probes inside the 3s unit-test budget.
  const first = await checkPropertySimulation({
    numRuns: 1,
    seed: 35,
    path: "1:10:8:10:9:9:9:9:9:10:9:10",
    commandsReplayPath: "/F:D",
    endOnFailure: true,
    testSabotage: { uncoalescedWakes: true },
  });
  expect(first.ok).toBe(false);
  const extractedPath = first.ok ? "" : (first.counterexamplePath ?? "");
  const extractedReplayPath = first.ok ? null : first.commandsReplayPath;
  const firstError = first.ok ? "" : first.errorMessage;
  expect(first.executedRuns).toBe(1);
  expect(extractedPath).toBe("1:10:8:10:9:9:9:9:9:10:9:10");
  expect(extractedReplayPath).toBe("/F:D");
  expect(firstError).toMatch(/INV1_MULTI_WAKE_ON_IDLE/u);

  const replayed = await checkPropertySimulation({
    numRuns: 1,
    seed: 35,
    path: extractedPath,
    ...(extractedReplayPath !== null ? { commandsReplayPath: extractedReplayPath } : {}),
    endOnFailure: true,
    testSabotage: { uncoalescedWakes: true },
  });
  expect(replayed.ok).toBe(false);
  expect(replayed.executedRuns).toBe(1);
  expect(replayed.ok ? "" : replayed.errorMessage).toBe(firstError);
});
