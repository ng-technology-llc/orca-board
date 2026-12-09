import { expect, it } from "vitest";
import { createFakeGithub } from "./merge-gate-fake-github-test-fixture.ts";
import {
  FAKE_PR_NUMBER,
  FAKE_REPO,
  jsonResponse,
  type FakeApiRequest,
  type FakeApiResponse,
} from "./merge-gate-fake-shapes-test-fixture.ts";
import { inspectMergeGate } from "./merge-gate-evidence.ts";
import {
  IMPL_PATH,
  SEALED_TEST_PATH,
  baselineScenario,
  rejected,
  runGate,
  type GateScenario,
} from "./merge-gate-scenario-test-fixture.ts";

function runWithWrapper(
  scenario: GateScenario,
  wrap: (
    base: (request: FakeApiRequest) => Promise<FakeApiResponse>,
  ) => (request: FakeApiRequest) => Promise<FakeApiResponse>,
): ReturnType<typeof inspectMergeGate> {
  const fake = createFakeGithub(scenario.state);
  const rows = new Map(scenario.registered.map((row) => [row.sha, row]));
  return inspectMergeGate({
    runApi: wrap(fake.runApi),
    repo: FAKE_REPO,
    prNumber: FAKE_PR_NUMBER,
    expectedCommitSha: scenario.state.headSha,
    sealedTests: scenario.sealedTests,
    allowedPaths: scenario.allowedPaths,
    maxFiles: scenario.maxFiles,
    requiredChecks: scenario.requiredChecks,
    pushedCommits: { getPushedCommit: (sha: string) => rows.get(sha) ?? null },
  });
}

it("falls back to step-by-step subtree lookups when recursive git/trees returns truncated: true", async () => {
  const scenario = baselineScenario();
  let recursiveCalls = 0;
  let nonRecursiveCalls = 0;
  const result = await runWithWrapper(scenario, (base) => async (request) => {
    const response = await base(request);
    if (request.path.includes("git/trees/") && request.path.includes("recursive=1")) {
      recursiveCalls += 1;
      if (response.kind === "response" && typeof response.body === "object" && response.body !== null) {
        return { ...response, body: { ...response.body, tree: [], truncated: true } };
      }
    } else if (request.path.includes("git/trees/")) {
      nonRecursiveCalls += 1;
    }
    return response;
  });
  expect(result).toMatchObject({ ok: true });
  expect(recursiveCalls).toBe(1);
  expect(nonRecursiveCalls).toBeGreaterThanOrEqual(5);
});

it("rejects tampered sealed test even when recursive git/trees is truncated", async () => {
  const scenario = baselineScenario();
  scenario.state.treeFiles = scenario.state.treeFiles.map((file) =>
    file.path === SEALED_TEST_PATH ? { ...file, mode: "100755" } : file,
  );
  const result = await runWithWrapper(scenario, (base) => async (request) => {
    const response = await base(request);
    if (
      request.path.includes("git/trees/") &&
      request.path.includes("recursive=1") &&
      response.kind === "response" &&
      typeof response.body === "object" &&
      response.body !== null
    ) {
      return { ...response, body: { ...response.body, tree: [], truncated: true } };
    }
    return response;
  });
  expect(result).toMatchObject(rejected("sealed_test_mismatch"));
});

it("rejects with evidence_inconsistent on network error or HTTP 500", async () => {
  const scenarioA = baselineScenario();
  await expect(
    runWithWrapper(scenarioA, () => () => Promise.resolve({ kind: "network_error", reason: "ECONNRESET" })),
  ).resolves.toMatchObject(rejected("evidence_inconsistent"));

  const scenarioB = baselineScenario();
  await expect(
    runWithWrapper(scenarioB, (base) => (request) =>
      request.path.includes("/check-runs")
        ? Promise.resolve(jsonResponse(500, { message: "server error" }))
        : base(request),
    ),
  ).resolves.toMatchObject(rejected("evidence_inconsistent"));
});

it("stops pagination loop when Link rel=next repeats a visited URL", async () => {
  const scenario = baselineScenario();
  const result = await runWithWrapper(scenario, (base) => async (request) => {
    const response = await base(request);
    if (request.path.includes("/check-runs") && response.kind === "response") {
      return {
        ...response,
        headers: {
          ...response.headers,
          link: `<${request.path}>; rel="next"`,
        },
      };
    }
    return response;
  });
  expect(result).toMatchObject(rejected("evidence_inconsistent"));
});

it("rejects empty requiredChecks list with required_check_missing", async () => {
  const scenario = baselineScenario();
  scenario.requiredChecks = [];
  await expect(runGate(scenario)).resolves.toMatchObject(rejected("required_check_missing"));
});

it("rejects protected_path when changed PR file hits a protected path even if listed in allowedPaths", async () => {
  const scenario = baselineScenario();
  scenario.state.prFiles.push({ filename: "package.json", status: "modified" });
  scenario.state.compareFiles.push({ filename: "package.json", status: "modified" });
  scenario.allowedPaths = [IMPL_PATH, SEALED_TEST_PATH, "package.json"];
  await expect(runGate(scenario)).resolves.toMatchObject(rejected("protected_path"));
});

it("rejects too_many_files when changed PR files exceed maxFiles", async () => {
  const scenario = baselineScenario();
  scenario.maxFiles = 1;
  await expect(runGate(scenario)).resolves.toMatchObject(rejected("too_many_files"));
});

it.each([0, -1, 1.5, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
  "rejects non-positive or non-integer maxFiles %s",
  async (badMaxFiles) => {
    const scenario = baselineScenario();
    scenario.maxFiles = badMaxFiles;
    await expect(runGate(scenario)).resolves.toMatchObject(rejected("too_many_files"));
  },
);

it("rejects renamed file missing previous_filename with evidence_inconsistent", async () => {
  const scenario = baselineScenario();
  const result = await runWithWrapper(scenario, (base) => async (request) => {
    const response = await base(request);
    if (response.kind === "response" && /\/pulls\/\d+\/files/u.test(request.path) && Array.isArray(response.body)) {
      const updated = response.body.map((item: unknown) =>
        typeof item === "object" && item !== null ? { ...item, status: "renamed" } : item,
      );
      return { ...response, body: updated };
    }
    return response;
  });
  expect(result).toMatchObject(rejected("evidence_inconsistent"));
});
