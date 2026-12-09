import {
  GitBranchNameSchema,
  GithubRepoSlugSchema,
  RemoteRepoProjectIdSchema,
} from "@orca-board/contract";
import { afterEach, describe, expect, it } from "vitest";
import { createSqliteStoreBundle } from "../sqlite-store-bundle.ts";
import type { StoragePort } from "../sqlite-store.ts";
import type { FrontGatePushedCommitRecord } from "./outbound-types.ts";

const PROJECT_ID = RemoteRepoProjectIdSchema.parse("repo:111122223333444455556666");
const REPO = GithubRepoSlugSchema.parse("acme/demo");
const BRANCH = GitBranchNameSchema.parse("feat/pushed-commits");
const SHA_1 = "1".repeat(40);
const SHA_2 = "2".repeat(40);
const SHA_3 = "3".repeat(40);

const stores: StoragePort[] = [];
afterEach(() => {
  while (stores.length > 0) stores.pop()?.close();
});

function makeRecord(overrides: Partial<FrontGatePushedCommitRecord> & { readonly commitSha: string }): FrontGatePushedCommitRecord {
  return {
    projectId: PROJECT_ID,
    githubRepo: REPO,
    branch: BRANCH,
    allNoreply: true,
    actorKind: "role",
    actorLabel: "worker",
    approvedBlockId: null,
    pushedAt: "2026-12-09T01:00:00.000Z",
    ...overrides,
  };
}

describe("SqliteFrontGatePushedCommitsRepo", () => {
  it("records multiple commits with exact allNoreply flags and queries by project or repo", () => {
    const bundle = createSqliteStoreBundle({ dbFile: ":memory:", backupsDir: "" });
    stores.push(bundle.store);

    bundle.frontGateStore.recordPushedCommits([]);
    bundle.frontGateStore.recordPushedCommits([
      makeRecord({ commitSha: SHA_1.toUpperCase(), allNoreply: true }),
      makeRecord({ commitSha: SHA_2, allNoreply: false }),
      makeRecord({ commitSha: SHA_3, allNoreply: true }),
    ]);

    const byProject = bundle.frontGateStore.listPushedCommitsByShas({
      projectId: PROJECT_ID,
      commitShas: [SHA_1, SHA_2, SHA_2, "f".repeat(40)],
    });
    expect(byProject.map((r) => [r.commitSha, r.allNoreply])).toEqual([
      [SHA_1, true],
      [SHA_2, false],
    ]);

    const byRepo = bundle.frontGateStore.listPushedCommitsByRepoAndShas({
      githubRepo: REPO,
      commitShas: [SHA_3, SHA_1],
    });
    expect(byRepo.map((r) => [r.commitSha, r.allNoreply])).toEqual([
      [SHA_3, true],
      [SHA_1, true],
    ]);
  });

  it("upserts idempotently when the same (projectId, commitSha) is pushed again", () => {
    const bundle = createSqliteStoreBundle({ dbFile: ":memory:", backupsDir: "" });
    stores.push(bundle.store);

    bundle.frontGateStore.recordPushedCommits([
      makeRecord({ commitSha: SHA_1, allNoreply: false, pushedAt: "2026-12-09T01:00:00.000Z" }),
    ]);
    bundle.frontGateStore.recordPushedCommits([
      makeRecord({ commitSha: SHA_1, allNoreply: true, pushedAt: "2026-12-09T02:00:00.000Z" }),
    ]);

    const rows = bundle.frontGateStore.listPushedCommitsByShas({
      projectId: PROJECT_ID,
      commitShas: [SHA_1],
    });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      commitSha: SHA_1,
      allNoreply: true,
      pushedAt: "2026-12-09T02:00:00.000Z",
    });
  });
});
