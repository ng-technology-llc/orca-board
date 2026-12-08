import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { createGithubMergeAdapter } from "./github-merge-adapter.ts";

const HEAD_SHA = "1111111111111111111111111111111111111111";
const BLOB_OID = "2222222222222222222222222222222222222222";
const MERGE_SHA = "3333333333333333333333333333333333333333";
const TEST_CONTENT = "expect(1).toBe(1);\n";
const TEST_HASH = createHash("sha256").update(TEST_CONTENT).digest("hex");

it("inspects PR check-runs, blob SHA-256, and noreply authors strictly against headSha and executes SHA-pinned rebase merge", async () => {
  const calls: Array<{ readonly args: readonly string[]; readonly body: Record<string, unknown> | undefined }> = [];
  const adapter = createGithubMergeAdapter((args, body) => {
    calls.push({ args, body });
    const endpoint = args[1] ?? "";
    if (endpoint === "repos/org/repo/pulls/42") {
      return Promise.resolve({ ok: true, data: { number: 42, merged: false, mergeable: true, head: { sha: HEAD_SHA } } });
    }
    if (endpoint === `repos/org/repo/commits/${HEAD_SHA}/check-runs`) {
      return Promise.resolve({
        ok: true,
        data: { check_runs: [{ name: "ci-check", status: "completed", conclusion: "success", output: { summary: "apps/board/src/row.test.tsx passed" } }] },
      });
    }
    if (endpoint === `repos/org/repo/commits/${HEAD_SHA}/status`) {
      return Promise.resolve({ ok: true, data: { state: "success", total_count: 1 } });
    }
    if (endpoint === "repos/org/repo/pulls/42/files?per_page=100") {
      return Promise.resolve({
        ok: true,
        data: [{ filename: "apps/board/src/row.test.tsx", sha: BLOB_OID, status: "added" }],
      });
    }
    if (endpoint === "repos/org/repo/pulls/42/commits?per_page=100") {
      return Promise.resolve({
        ok: true,
        data: [{ commit: { author: { email: "12345+dev@users.noreply.github.com" } } }],
      });
    }
    if (endpoint === `repos/org/repo/git/blobs/${BLOB_OID}`) {
      return Promise.resolve({
        ok: true,
        data: { encoding: "base64", content: Buffer.from(TEST_CONTENT, "utf8").toString("base64") },
      });
    }
    if (endpoint === "repos/org/repo/pulls/42/merge") {
      return Promise.resolve({ ok: true, data: { merged: true, sha: MERGE_SHA } });
    }
    return Promise.resolve({ ok: false, reason: "unexpected_endpoint" });
  });

  const inspected = await adapter.inspectPullRequest({
    repo: "org/repo",
    prNumber: 42,
    sealedManifest: [{ path: "apps/board/src/row.test.tsx", blobOid: BLOB_OID, sha256: TEST_HASH, mode: "100644" }],
  });
  expect(inspected).toMatchObject({
    ok: true,
    snapshot: {
      headSha: HEAD_SHA,
      ciAllGreen: true,
      allCommitsPreserveNoreply: true,
      observedAcceptanceFiles: [{ path: "apps/board/src/row.test.tsx", blobOid: BLOB_OID, sha256: TEST_HASH }],
    },
  });

  const merged = await adapter.executeRebaseMerge({ repo: "org/repo", prNumber: 42, expectedHeadSha: HEAD_SHA });
  expect(merged).toEqual({ ok: true, mergeCommitSha: MERGE_SHA });
  const mergeCall = calls.find((c) => c.args[1] === "repos/org/repo/pulls/42/merge");
  expect(mergeCall?.body).toEqual({ merge_method: "rebase", sha: HEAD_SHA });
});
