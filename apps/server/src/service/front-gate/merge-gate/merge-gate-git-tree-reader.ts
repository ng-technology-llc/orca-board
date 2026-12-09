import { fetchJson, type ReadOutcome } from "./merge-gate-github-reader.ts";
import {
  GitBlobResponseSchema,
  GitCommitResponseSchema,
  GitTreeResponseSchema,
  type GitBlobPayload,
  type GitTreeEntry,
} from "./merge-gate-github-schemas.ts";
import { rejectEvidence, type MergeGateRunApi } from "./merge-gate-types.ts";

async function resolveTruncatedTreePath(
  runApi: MergeGateRunApi,
  repo: string,
  rootTreeSha: string,
  targetPath: string,
  dirCache: Map<string, readonly GitTreeEntry[]>,
): Promise<ReadOutcome<GitTreeEntry | null>> {
  const segments = targetPath.split("/");
  let currentTreeSha = rootTreeSha;
  for (let i = 0; i < segments.length; i += 1) {
    const segment = segments[i];
    if (segment === undefined) return { ok: true, data: null };
    let entries = dirCache.get(currentTreeSha);
    if (entries === undefined) {
      const path = `repos/${repo}/git/trees/${currentTreeSha}`;
      const fetched = await fetchJson(runApi, path, GitTreeResponseSchema, "git/trees");
      if (!fetched.ok) return rejectEvidence("evidence_inconsistent", fetched.detail, fetched.transient);
      entries = fetched.data.tree;
      dirCache.set(currentTreeSha, entries);
    }
    const found = entries.find((entry) => entry.path === segment);
    if (found === undefined) return { ok: true, data: null };
    if (i === segments.length - 1) return { ok: true, data: found };
    if (found.type !== "tree") return { ok: true, data: null };
    currentTreeSha = found.sha;
  }
  return { ok: true, data: null };
}

export async function readCommitTreeEntries(
  runApi: MergeGateRunApi,
  repo: string,
  commitSha: string,
  targetPaths: readonly string[],
): Promise<ReadOutcome<ReadonlyMap<string, GitTreeEntry>>> {
  const commitPath = `repos/${repo}/git/commits/${commitSha}`;
  const commitRes = await fetchJson(runApi, commitPath, GitCommitResponseSchema, "git/commits");
  if (!commitRes.ok) return rejectEvidence("evidence_inconsistent", commitRes.detail, commitRes.transient);
  if (commitRes.data.sha !== commitSha) {
    return rejectEvidence("evidence_inconsistent", "git/commits: commit sha mismatch");
  }

  const rootTreeSha = commitRes.data.tree.sha;
  const treePath = `repos/${repo}/git/trees/${rootTreeSha}?recursive=1`;
  const treeRes = await fetchJson(runApi, treePath, GitTreeResponseSchema, "git/trees");
  if (!treeRes.ok) return rejectEvidence("evidence_inconsistent", treeRes.detail, treeRes.transient);

  if (treeRes.data.truncated !== true) {
    const map = new Map<string, GitTreeEntry>();
    for (const entry of treeRes.data.tree) {
      map.set(entry.path, entry);
    }
    return { ok: true, data: map };
  }

  const map = new Map<string, GitTreeEntry>();
  const dirCache = new Map<string, readonly GitTreeEntry[]>();
  for (const targetPath of targetPaths) {
    const resolved = await resolveTruncatedTreePath(runApi, repo, rootTreeSha, targetPath, dirCache);
    if (!resolved.ok) return resolved;
    if (resolved.data !== null) {
      map.set(targetPath, resolved.data);
    }
  }
  return { ok: true, data: map };
}

export async function readGitBlob(
  runApi: MergeGateRunApi,
  repo: string,
  blobOid: string,
): Promise<ReadOutcome<GitBlobPayload>> {
  const path = `repos/${repo}/git/blobs/${blobOid}`;
  const fetched = await fetchJson(runApi, path, GitBlobResponseSchema, "git/blobs");
  if (!fetched.ok) {
    const code = fetched.status === 404 ? "sealed_test_mismatch" : "evidence_inconsistent";
    return rejectEvidence(code, fetched.detail, fetched.transient);
  }
  return { ok: true, data: fetched.data };
}
