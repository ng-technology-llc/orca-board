import { expect, it } from "vitest";
import type { FetchLike } from "../stopgap-github.ts";
import {
  buildFailureIssueTitle,
  buildSeedMarker,
  formatFailureIssueBody,
  formatHubSimSummaryMarkdown,
  formatMissingReportSummaryMarkdown,
  syncHubSimFailureIssue,
  type HubSimNightlyReport,
} from "./hub-sim-report.ts";

const SAMPLE_FAILURE_REPORT: HubSimNightlyReport = {
  ok: false,
  seed: 20261207,
  requestedRuns: 5000,
  executedRuns: 173,
  totalMidTxKills: 412,
  durationMs: 1850,
  numShrinks: 7,
  counterexamplePath: "172:2:2:9:9:10:10:10",
  commandsReplayPath: "t:B",
  counterexample:
    '[SimFault(probe),SimEvent(ci_failed, wg1, s1, kill@null, wireKill=false),SimAlarmTick(31000ms, prog=false, kill@null)]',
  errorMessage: "INV6_STUCK_AI_UNDETECTED: stuck working role remained undetected",
  reportMessage: "Property failed after 173 tests",
  replayCommand:
    'ORCA_HUB_SIM_SEED=20261207 ORCA_HUB_SIM_PATH="172:2:2:9:9:10:10:10" ORCA_HUB_SIM_REPLAY_PATH="t:B" pnpm exec vitest run apps/server/src/service/hub/hub-simulation.test.ts',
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

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

it("formatHubSimSummaryMarkdown outputs concise pass table and detailed failure repro", () => {
  const passMd = formatHubSimSummaryMarkdown({
    report: SAMPLE_PASS_REPORT,
    runUrl: "https://github.com/ng-technology-llc/orca-board/actions/runs/999",
    commitSha: "abcdef1234567890",
    issueOutcome: null,
  });
  expect(passMd).toContain("✅ 通过");
  expect(passMd).toContain("`424242`");
  expect(passMd).toContain("5000 / 5000");
  expect(passMd).toContain("41.23s (41230 ms)");

  const failMd = formatHubSimSummaryMarkdown({
    report: SAMPLE_FAILURE_REPORT,
    runUrl: "https://github.com/ng-technology-llc/orca-board/actions/runs/1000",
    commitSha: "abcdef1234567890",
    issueOutcome: {
      kind: "created",
      number: 201,
      htmlUrl: "https://github.com/ng-technology-llc/orca-board/issues/201",
    },
  });
  expect(failMd).toContain("❌ 失败");
  expect(failMd).toContain("`20261207`");
  expect(failMd).toContain("172:2:2:9:9:10:10:10");
  expect(failMd).toContain("SimFault(probe)");
  expect(failMd).toContain("ORCA_HUB_SIM_SEED=20261207");
  expect(failMd).toContain("[#201]");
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

it("formatFailureIssueBody embeds seed dedup marker and exact replay command", () => {
  const body = formatFailureIssueBody({
    report: SAMPLE_FAILURE_REPORT,
    runUrl: "https://github.com/ng-technology-llc/orca-board/actions/runs/1002",
    commitSha: "abcdef1",
  });
  expect(body).toContain(buildSeedMarker(20261207));
  expect(body).toContain("INV6_STUCK_AI_UNDETECTED");
  expect(body).toContain(SAMPLE_FAILURE_REPORT.replayCommand);
});

it("syncHubSimFailureIssue creates a bug-labeled issue when no open issue matches the seed", async () => {
  const requests: { readonly method: string; readonly url: string; readonly body?: string }[] = [];
  const fetchImpl: FetchLike = (url, init) => {
    const method = init?.method ?? "GET";
    const bodyText = typeof init?.body === "string" ? init.body : undefined;
    requests.push({ method, url, ...(bodyText !== undefined ? { body: bodyText } : {}) });
    if (method === "GET") {
      return Promise.resolve(
        jsonResponse([
          {
            number: 10,
            title: buildFailureIssueTitle(20261207),
            body: buildSeedMarker(20261207),
            html_url: "https://github.com/ng-technology-llc/orca-board/pull/10",
            pull_request: { url: "https://api.github.com/repos/x/y/pulls/10" },
          },
          {
            number: 11,
            title: buildFailureIssueTitle(9999),
            body: buildSeedMarker(9999),
            html_url: "https://github.com/ng-technology-llc/orca-board/issues/11",
          },
        ]),
      );
    }
    return Promise.resolve(
      jsonResponse(
        {
          number: 205,
          html_url: "https://github.com/ng-technology-llc/orca-board/issues/205",
        },
        201,
      ),
    );
  };

  const outcome = await syncHubSimFailureIssue({
    repo: { owner: "ng-technology-llc", repo: "orca-board" },
    token: "test-token",
    report: SAMPLE_FAILURE_REPORT,
    runUrl: "https://github.com/ng-technology-llc/orca-board/actions/runs/1002",
    commitSha: "abcdef1",
    fetchImpl,
  });

  expect(outcome).toEqual({
    kind: "created",
    number: 205,
    htmlUrl: "https://github.com/ng-technology-llc/orca-board/issues/205",
  });
  expect(requests.map((r) => r.method)).toEqual(["GET", "POST"]);
  expect(requests[1]?.body ?? "").toContain('"labels":["bug"]');
  expect(requests[1]?.body ?? "").toContain(buildSeedMarker(20261207));
});

it("syncHubSimFailureIssue deduplicates against existing open bug issues across pagination", async () => {
  let postCount = 0;
  const page1 = [...Array(100).keys()].map((i) => ({
    number: i + 1,
    title: `Other bug ${String(i + 1)}`,
    body: `<!-- orca-hub-sim-seed:${String(i + 1)} -->`,
    html_url: `https://github.com/ng-technology-llc/orca-board/issues/${String(i + 1)}`,
  }));
  const fetchImpl: FetchLike = (url, init) => {
    if ((init?.method ?? "GET") === "POST") {
      postCount += 1;
      return Promise.resolve(jsonResponse({ number: 999, html_url: "https://example.com/999" }, 201));
    }
    if (url.includes("&page=1")) {
      return Promise.resolve(jsonResponse(page1));
    }
    return Promise.resolve(
      jsonResponse([
        {
          number: 188,
          title: buildFailureIssueTitle(20261207),
          body: `details\n${buildSeedMarker(20261207)}`,
          html_url: "https://github.com/ng-technology-llc/orca-board/issues/188",
        },
      ]),
    );
  };

  const outcome = await syncHubSimFailureIssue({
    repo: { owner: "ng-technology-llc", repo: "orca-board" },
    token: "test-token",
    report: SAMPLE_FAILURE_REPORT,
    runUrl: null,
    commitSha: null,
    fetchImpl,
  });

  expect(outcome).toEqual({
    kind: "existing",
    number: 188,
    htmlUrl: "https://github.com/ng-technology-llc/orca-board/issues/188",
  });
  expect(postCount).toBe(0);
});

it("syncHubSimFailureIssue surfaces GitHub API failures without swallowing", async () => {
  const fetchImpl: FetchLike = () =>
    Promise.resolve(jsonResponse({ message: "Internal Server Error" }, 500));

  await expect(
    syncHubSimFailureIssue({
      repo: { owner: "ng-technology-llc", repo: "orca-board" },
      token: "test-token",
      report: SAMPLE_FAILURE_REPORT,
      runUrl: null,
      commitSha: null,
      fetchImpl,
    }),
  ).rejects.toThrow(/HTTP 500/u);
});
