import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CONTRACT_VERSION,
  CONTRACT_VERSION_HEADER,
  deriveRemoteProjectId,
  parseJson,
} from "@orca-board/contract";
import { expect, it } from "vitest";
import { z } from "zod";
import { loadServerConfig } from "./adapters/config.ts";
import type { HerdrDispatchPort } from "./adapters/herdr-dispatch.ts";
import type { HerdrClientPort } from "./adapters/herdr-types.ts";
import { API_PREFIX, startServer } from "./index.ts";

const PROJECT_ID = deriveRemoteProjectId("https://github.com/ng-technology-llc/orca-board.git") ?? "";
const SHA_1 = "1111111111111111111111111111111111111111";
const SHA_2 = "2222222222222222222222222222222222222222";
const BLOB_1 = "3333333333333333333333333333333333333333";
const HASH_1 = "a".repeat(64);
const TEST_PATH = "apps/board/src/row.acceptance.test.tsx";
const CODE_PATH = "apps/board/src/row.tsx";

function buildFakeHerdr(projectDir: string): {
  readonly herdrClient: HerdrClientPort;
  readonly herdrDispatch: HerdrDispatchPort;
} {
  let termSeq = 0;
  const herdrClient: HerdrClientPort = {
    start: (handlers) =>
      Promise.resolve(
        handlers.onSnapshot({
          source: "initial",
          seq: 0,
          terminals: [{
            address: "seed-1", labels: {}, argv: ["bash"], cwd: projectDir,
            state: "live", created_ms: Date.now() - 1000, title: "shell", turn: 0, reported: true,
          }],
          machines: [],
        }),
      ),
    close: () => Promise.resolve(),
    isConnected: () => true,
    listTerminals: () => Promise.resolve({ terminals: [], hidden_finished: 0, machines: [] }),
    listMachines: () => Promise.resolve([]),
    execOnMachine: () => Promise.resolve({ stdout: "", stderr: "", truncated: false, timed_out: false, ms: 1, code: 0 }),
  };
  const herdrDispatch: HerdrDispatchPort = {
    sendToTerminal: () => Promise.resolve({ turn: 1 }),
    runTerminal: (params) => {
      termSeq += 1;
      return Promise.resolve({
        address: `t-${String(termSeq)}`,
        labels: params.labels ?? {},
        argv: [...params.argv],
        cwd: params.cwd ?? projectDir,
        state: "live",
        created_ms: Date.now(),
        title: params.name ?? "role",
        turn: 0,
        reported: true,
      });
    },
  };
  return { herdrClient, herdrDispatch };
}

async function startFastLaneTestServer(dir: string) {
  const config = loadServerConfig({ env: { ORCA_HOME: dir, ORCA_PORT: "0" }, homeDir: dir });
  const { herdrClient, herdrDispatch } = buildFakeHerdr(dir);
  return startServer({
    config,
    herdrClient,
    herdrDispatch,
    resolveProjectCwd: () => dir,
    githubMergeGate: {
      inspectPullRequest: ({ prNumber }) => Promise.resolve({
        ok: true,
        snapshot: {
          prNumber, headSha: SHA_1, mergeable: true, merged: false, ciAllGreen: true, ciGuardPassed: true,
          ciExecutedTestPaths: [TEST_PATH], ciBugReproFailedOnBase: null, changedPaths: [CODE_PATH, TEST_PATH],
          observedAcceptanceFiles: [{ path: TEST_PATH, blobOid: BLOB_1, sha256: HASH_1, mode: "100644", status: "added" }],
          allCommitsPreserveNoreply: true,
        },
      }),
      executeRebaseMerge: () => Promise.resolve({ ok: true, mergeCommitSha: SHA_2 }),
    },
  });
}

async function apiJson<T>(
  baseUrl: string,
  token: string,
  method: "GET" | "POST",
  path: string,
  schema: z.ZodType<T>,
  body?: unknown,
): Promise<{ readonly status: number; readonly data: T | null }> {
  const res = await fetch(`${baseUrl}${API_PREFIX}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      [CONTRACT_VERSION_HEADER]: CONTRACT_VERSION,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  if (!res.ok) return { status: res.status, data: null };
  return { status: res.status, data: parseJson(text, schema) };
}

it("serves fast-lane work-group creation, merge policy toggle, accounting query, and post-merge issue recording over HTTP", async () => {
  const dir = mkdtempSync(join(tmpdir(), "orca-fast-lane-int-"));
  const server = await startFastLaneTestServer(dir);
  try {
    const policy = await apiJson(
      server.baseUrl, server.ownerToken, "GET", "/work-groups/merge-policy",
      z.object({ autoMergeEnabled: z.boolean(), source: z.string() }),
    );
    expect(policy.status).toBe(200);
    expect(policy.data).toEqual({ autoMergeEnabled: false, source: "config_default" });

    const created = await apiJson(
      server.baseUrl, server.ownerToken, "POST", "/work-groups/fast-track",
      z.object({ workGroupId: z.string(), track: z.literal("fast_track"), scopeLockAcquired: z.boolean() }),
      {
        projectId: PROJECT_ID, issueNumber: 112, title: "HTTP fast-track test",
        goal: "Ship small fix", nonGoals: "None", verificationCriteria: "Tests pass",
        allowedPaths: [CODE_PATH, TEST_PATH], allowUnisolatedFallback: true,
      },
    );
    expect(created.status).toBe(200);
    expect(created.data?.scopeLockAcquired).toBe(true);
    const wgId = created.data?.workGroupId ?? "";

    const toggled = await apiJson(
      server.baseUrl, server.ownerToken, "POST", "/work-groups/merge-policy",
      z.object({ autoMergeEnabled: z.boolean(), source: z.string() }),
      { autoMergeEnabled: true },
    );
    expect(toggled.status).toBe(200);
    expect(toggled.data).toEqual({ autoMergeEnabled: true, source: "owner_override" });

    const pm = await apiJson(
      server.baseUrl, server.ownerToken, "POST", `/work-groups/${encodeURIComponent(wgId)}/accounting/post-merge-issues`,
      z.object({ postMergeIssueCount: z.number() }),
      { linkedIssueNumber: 199, summary: "Minor follow-up bug" },
    );
    expect(pm.status).toBe(200);
    expect(pm.data?.postMergeIssueCount).toBe(1);

    const listed = await apiJson(
      server.baseUrl, server.ownerToken, "GET", "/work-groups/accounting",
      z.object({ summary: z.object({ totalTasks: z.number(), totalPostMergeIssues: z.number() }) }),
    );
    expect(listed.status).toBe(200);
    expect(listed.data?.summary).toEqual({ totalTasks: 1, totalPostMergeIssues: 1 });
  } finally {
    await server.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

it("blocks role tokens from owner-only merge-policy and fast-track creation endpoints with 403", async () => {
  const dir = mkdtempSync(join(tmpdir(), "orca-fast-lane-auth-"));
  const server = await startFastLaneTestServer(dir);
  try {
    const issued = server.authService.issueCredential({
      kind: "role", role: "worker", machineCode: "m2", projectId: PROJECT_ID, workGroupId: "m1:wg-112-auth0001", issueNumber: 112,
    });
    const policyPost = await apiJson(
      server.baseUrl, issued.token, "POST", "/work-groups/merge-policy", z.unknown(), { autoMergeEnabled: true },
    );
    expect(policyPost.status).toBe(403);

    const createPost = await apiJson(
      server.baseUrl, issued.token, "POST", "/work-groups/fast-track", z.unknown(),
      {
        projectId: PROJECT_ID, issueNumber: 112, title: "Unauthorized",
        goal: "g", nonGoals: "ng", verificationCriteria: "vc", allowedPaths: [CODE_PATH],
      },
    );
    expect(createPost.status).toBe(403);
  } finally {
    await server.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
