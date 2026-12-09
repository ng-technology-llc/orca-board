/**
 * Baseline "everything is fine" scenario for the merge gate tests plus small builders that
 * break exactly one thing at a time. Each test mutates a fresh scenario and runs the real gate
 * against the fake GitHub; nothing but the lowest-level `runApi` port is faked.
 */
import { loadServerConfig } from "../../../adapters/config.ts";
import { createFakeGithub } from "./merge-gate-fake-github-test-fixture.ts";
import {
  FAKE_PR_NUMBER,
  FAKE_REPO,
  fakeSha,
  gitBlobOid,
  sha256Hex,
  type FakeChangedFile,
  type FakeCommit,
  type FakeGithubState,
  type FakeTreeFile,
} from "./merge-gate-fake-shapes-test-fixture.ts";
import { inspectMergeGate } from "./merge-gate-evidence.ts";

export const SEALED_TEST_PATH = "apps/server/src/demo/widget.test.ts";
export const IMPL_PATH = "apps/server/src/demo/widget.ts";
export const HELPER_PATH = "apps/server/src/demo/widget-helper.ts";
export const SEALED_TEST_CONTENT = [
  'import { expect, it } from "vitest";',
  'import { widget } from "./widget.ts";',
  "",
  'it("widget doubles its input", () => {',
  "  expect(widget(2)).toBe(4);",
  "});",
  "",
].join("\n");

export const SUITE = {
  guardTarget: 1001,
  ciPullRequest: 1002,
  ciPush: 1003,
  secretsPullRequest: 1004,
  secretsPush: 1005,
} as const;

type RequiredChecks = ReturnType<typeof loadServerConfig>["hub"]["merge_gate_required_checks"];

interface PushedCommitRow {
  readonly sha: string;
  readonly allNoreply: boolean;
}

export interface GateScenario {
  readonly state: FakeGithubState;
  registered: PushedCommitRow[];
  sealedTests: { readonly path: string; readonly mode: "100644"; readonly blobOid: string; readonly sha256: string }[];
  allowedPaths: string[];
  maxFiles: number;
  requiredChecks: RequiredChecks;
}

function defaultRequiredChecks(): RequiredChecks {
  return loadServerConfig({ env: { ORCA_HOME: "/virtual/orca-home" }, readFileText: () => null }).hub
    .merge_gate_required_checks;
}

export function noreplyEmail(n: number): string {
  return `${String(1000 + n)}+worker${String(n)}@users.noreply.github.com`;
}

function commitChain(count: number, baseSha: string): FakeCommit[] {
  const commits: FakeCommit[] = [];
  let parentSha = baseSha;
  for (let i = 1; i <= count; i += 1) {
    const sha = fakeSha(`commit:${String(i)}`);
    commits.push({ sha, parentSha, authorEmail: noreplyEmail(i) });
    parentSha = sha;
  }
  return commits;
}

function baselineTree(): FakeTreeFile[] {
  return [
    { path: "README.md", mode: "100644", content: "# demo\n" },
    { path: "package.json", mode: "100644", content: "{}\n" },
    { path: "scripts/run.sh", mode: "100755", content: "#!/bin/sh\n" },
    { path: IMPL_PATH, mode: "100644", content: "export const widget = (n: number): number => n * 2;\n" },
    { path: HELPER_PATH, mode: "100644", content: "export const helper = 1;\n" },
    { path: SEALED_TEST_PATH, mode: "100644", content: SEALED_TEST_CONTENT },
  ];
}

function baselineState(): FakeGithubState {
  const baseSha = fakeSha("base");
  const commits = commitChain(2, baseSha);
  const headSha = commits[commits.length - 1]?.sha ?? baseSha;
  const files: FakeChangedFile[] = [
    { filename: IMPL_PATH, status: "modified" },
    { filename: SEALED_TEST_PATH, status: "added" },
  ];
  const success = { status: "completed", conclusion: "success" } as const;
  return {
    baseSha,
    headSha,
    prHeadSha: headSha,
    headAfterEvidence: null,
    prCommits: [...commits],
    compareCommits: [...commits],
    prFiles: [...files],
    compareFiles: [...files],
    treeFiles: baselineTree(),
    blobOverrides: new Map(),
    treeOidOverrides: new Map(),
    checkRuns: [
      { name: "guard", ...success, suiteId: SUITE.guardTarget },
      { name: "check", ...success, suiteId: SUITE.ciPush },
      { name: "check", ...success, suiteId: SUITE.ciPullRequest },
      { name: "gitleaks", ...success, suiteId: SUITE.secretsPush },
      { name: "gitleaks", ...success, suiteId: SUITE.secretsPullRequest },
    ],
    workflowRuns: [
      { name: "pr-policy-guard", path: ".github/workflows/pr-policy-guard.yml", event: "pull_request_target", suiteId: SUITE.guardTarget },
      { name: "ci", path: ".github/workflows/ci.yml", event: "push", suiteId: SUITE.ciPush },
      { name: "ci", path: ".github/workflows/ci.yml", event: "pull_request", suiteId: SUITE.ciPullRequest },
      { name: "secrets", path: ".github/workflows/secrets.yml", event: "push", suiteId: SUITE.secretsPush },
      { name: "secrets", path: ".github/workflows/secrets.yml", event: "pull_request", suiteId: SUITE.secretsPullRequest },
    ],
    shortfalls: {},
  };
}

function sealedRecord(path: string, content: string): GateScenario["sealedTests"][number] {
  return { path, mode: "100644", blobOid: gitBlobOid(content), sha256: sha256Hex(content) };
}

/** Two commits, both pushed through the front gate; all required checks green; files inside scope. */
export function baselineScenario(): GateScenario {
  const state = baselineState();
  return {
    state,
    registered: state.prCommits.map((commit) => ({ sha: commit.sha, allNoreply: true })),
    sealedTests: [sealedRecord(SEALED_TEST_PATH, SEALED_TEST_CONTENT)],
    allowedPaths: [IMPL_PATH, SEALED_TEST_PATH, HELPER_PATH],
    maxFiles: 3,
    requiredChecks: defaultRequiredChecks(),
  };
}

/** Replace the PR with a chain of `count` commits (head moves to the last one), all registered. */
export function useCommitChain(scenario: GateScenario, count: number): FakeCommit[] {
  const { state } = scenario;
  const commits = commitChain(count, state.baseSha);
  const headSha = commits[commits.length - 1]?.sha ?? state.baseSha;
  state.headSha = headSha;
  state.prHeadSha = headSha;
  state.prCommits = [...commits];
  state.compareCommits = [...commits];
  scenario.registered = commits.map((commit) => ({ sha: commit.sha, allNoreply: true }));
  return commits;
}

/**
 * Make the PR touch `inScope` files that are all inside the frozen scope, optionally followed by one
 * file outside it. Files keep their order, so whatever comes last sits on the last page.
 */
export function useManyFiles(scenario: GateScenario, inScope: number, outsidePath: string | null): void {
  const { state } = scenario;
  const generated = [...Array(inScope - 2).keys()].map((i) => `apps/server/src/demo/gen/file-${String(i).padStart(3, "0")}.ts`);
  const touched = [...generated, IMPL_PATH, SEALED_TEST_PATH, ...(outsidePath === null ? [] : [outsidePath])];
  for (const path of [...generated, ...(outsidePath === null ? [] : [outsidePath])]) {
    state.treeFiles.push({ path, mode: "100644", content: `export const value = ${JSON.stringify(path)};\n` });
  }
  const files = touched.map((filename): FakeChangedFile => ({ filename, status: filename === IMPL_PATH ? "modified" : "added" }));
  state.prFiles = [...files];
  state.compareFiles = [...files];
  scenario.allowedPaths = [...generated, IMPL_PATH, SEALED_TEST_PATH, HELPER_PATH];
  scenario.maxFiles = 200;
}

/** Add `count` extra green check runs (a CI matrix) to the `pull_request` CI suite, after the existing ones. */
export function addMatrixChecks(scenario: GateScenario, count: number): void {
  for (let i = 1; i <= count; i += 1) {
    scenario.state.checkRuns.push({
      name: `test (shard ${String(i).padStart(3, "0")})`,
      status: "completed",
      conclusion: "success",
      suiteId: SUITE.ciPullRequest,
    });
  }
}

export function removeChecks(scenario: GateScenario, predicate: (run: { name: string; suiteId: number }) => boolean): void {
  scenario.state.checkRuns = scenario.state.checkRuns.filter((run) => !predicate(run));
}

/** What a rejection with the given code must look like (extra fields are allowed). */
export function rejected(code: string): { readonly ok: false; readonly code: string } {
  return { ok: false, code };
}

export function runGate(scenario: GateScenario): ReturnType<typeof inspectMergeGate> {
  const fake = createFakeGithub(scenario.state);
  const rows = new Map(scenario.registered.map((row) => [row.sha, row]));
  return inspectMergeGate({
    runApi: fake.runApi,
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
