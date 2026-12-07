import { expect, it } from "vitest";
import {
  HubSimNightlyReportSchema,
  formatHubSimSummaryMarkdown,
  formatMissingReportSummaryMarkdown,
  type HubSimNightlyReport,
} from "./hub-sim-report.ts";

const SAMPLE_FAILURE_REPORT: HubSimNightlyReport = {
  ok: false,
  seed: 102,
  requestedRuns: 5000,
  executedRuns: 200,
  totalMidTxKills: 412,
  durationMs: 1850,
  numShrinks: 12,
  counterexamplePath: "199:3:2:10:9:9:9:10:10:10:10:10:10",
  commandsReplayPath: "/H:D",
  counterexample:
    '[SimFault(probe),SimEvent(ci_failed, wg1, s1, kill@null, wireKill=false),SimAlarmTick(31000ms, prog=false, kill@null) /*replayPath="/H:D"*/]',
  errorMessage: "INV6_STUCK_AI_UNDETECTED: stuck working role remained undetected",
  reportMessage: "Property failed after 200 tests",
  replayCommand:
    'ORCA_HUB_SIM_SEED=102 ORCA_HUB_SIM_PATH="199:3:2:10:9:9:9:10:10:10:10:10:10" ORCA_HUB_SIM_REPLAY_PATH="/H:D" pnpm exec vitest run apps/server/src/service/hub/hub-simulation.test.ts',
};

const SAMPLE_PASS_REPORT: HubSimNightlyReport = {
  ok: true,
  seed: 424242,
  requestedRuns: 5000,
  executedRuns: 5000,
  totalMidTxKills: 18000,
  durationMs: 41230,
  numShrinks: 0,
  counterexamplePath: null,
  commandsReplayPath: null,
  counterexample: null,
  errorMessage: null,
  reportMessage: null,
  replayCommand:
    "ORCA_HUB_SIM_SEED=424242 ORCA_HUB_SIM_RUNS=5000 pnpm exec vitest run apps/server/src/service/hub/hub-simulation.test.ts",
};

it("HubSimNightlyReportSchema validates structured pass and fail reports", () => {
  expect(HubSimNightlyReportSchema.parse(SAMPLE_PASS_REPORT)).toEqual(SAMPLE_PASS_REPORT);
  expect(HubSimNightlyReportSchema.parse(SAMPLE_FAILURE_REPORT)).toEqual(SAMPLE_FAILURE_REPORT);
});

it("formatHubSimSummaryMarkdown outputs concise pass table and detailed failure repro", () => {
  const passMd = formatHubSimSummaryMarkdown({
    report: SAMPLE_PASS_REPORT,
    runUrl: "https://github.com/ng-technology-llc/orca-board/actions/runs/999",
    commitSha: "abcdef1234567890",
  });
  expect(passMd).toContain("✅ 通过");
  expect(passMd).toContain("`424242`");
  expect(passMd).toContain("5000 / 5000");
  expect(passMd).toContain("41.23s (41230 ms)");

  const failMd = formatHubSimSummaryMarkdown({
    report: SAMPLE_FAILURE_REPORT,
    runUrl: "https://github.com/ng-technology-llc/orca-board/actions/runs/1000",
    commitSha: "abcdef1234567890",
  });
  expect(failMd).toContain("❌ 失败");
  expect(failMd).toContain("`102`");
  expect(failMd).toContain("199:3:2:10:9:9:9:10:10:10:10:10:10");
  expect(failMd).toContain("`/H:D`");
  expect(failMd).toContain("SimFault(probe)");
  expect(failMd).toContain('ORCA_HUB_SIM_REPLAY_PATH="/H:D"');
});

it("formatMissingReportSummaryMarkdown explains missing report failure clearly", () => {
  const md = formatMissingReportSummaryMarkdown({
    simOutcome: "failure",
    runUrl: "https://github.com/ng-technology-llc/orca-board/actions/runs/1001",
    commitSha: "deadbeef",
  });
  expect(md).toContain("❌ 失败");
  expect(md).toContain("`failure`");
  expect(md).toContain("`deadbeef`");
});
