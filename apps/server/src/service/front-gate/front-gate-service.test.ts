import {
  GithubRepoSlugSchema,
  RELEASE_PUBLIC_KEY_REPO_PATH,
  RemoteRepoProjectIdSchema,
  type GitBranchName,
  type ProjectId,
} from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import type {
  BareCommitInspection,
  GitBareRepoPort,
  GithubExecuteResult,
  GitleaksLeakHit,
  GitleaksScannerPort,
  ResearchExecuteResult,
} from "../../adapters/front-gate/outbound-types.ts";
import type { ServerLogger } from "../../adapters/logger.ts";
import { createSqliteStoreBundle } from "../../adapters/sqlite-store-bundle.ts";
import type { StoragePort } from "../../adapters/sqlite-store.ts";
import type { AuthenticatedCredential } from "../auth-service.ts";
import { createFrontGateService } from "./front-gate-service.ts";
import { isCommitAllNoreply } from "./git-policy-checker.ts";
import { createFiveCategoryLeakScanner } from "./leak-scanner.ts";
import { createOwnerQuoteMatcher } from "./owner-quote-matcher.ts";

const PROJECT_A: ProjectId = RemoteRepoProjectIdSchema.parse("repo:aaaaaaaaaaaaaaaaaaaaaaaa");
const PROJECT_B: ProjectId = RemoteRepoProjectIdSchema.parse("repo:bbbbbbbbbbbbbbbbbbbbbbbb");
const FAKE_SECRET = "FAKE_SECRET_UNIT_001122";
const FAKE_PRIVATE = "canary-private-word-unit";
const VALID_NOREPLY = "12345+octocat@users.noreply.github.com";

const OWNER_BOARD_AUTH: AuthenticatedCredential = { identity: { kind: "owner" }, origin: "board_device", boundAgentId: null };
const OWNER_CLI_AUTH: AuthenticatedCredential = { identity: { kind: "owner" }, origin: "owner_cli_file", boundAgentId: null };
const ROLE_M2_A: AuthenticatedCredential = {
  identity: { kind: "role", role: "worker", machineCode: "m2", projectId: PROJECT_A, workGroupId: "m2:wg-alpha", issueNumber: 96 },
  origin: "restricted_role", boundAgentId: "m2:t1", isWorkerRole: true,
};
const ROLE_M2_A_OTHER_WG: AuthenticatedCredential = {
  identity: { kind: "role", role: "worker", machineCode: "m2", projectId: PROJECT_A, workGroupId: "m2:wg-other", issueNumber: 96 },
  origin: "restricted_role", boundAgentId: "m2:t2", isWorkerRole: true,
};
const ROLE_M1_A: AuthenticatedCredential = {
  identity: { kind: "role", role: "worker", machineCode: "m1", projectId: PROJECT_A, workGroupId: "m1:wg-alpha", issueNumber: 96 },
  origin: "restricted_role", boundAgentId: "m1:t1", isWorkerRole: true,
};
const STANDALONE_M2: AuthenticatedCredential = {
  identity: { kind: "standalone_agent", machineCode: "m2", agentId: "m2:t9" },
  origin: "restricted_hook", boundAgentId: "m2:t9",
};

function createNoopLogger(): ServerLogger {
  return {
    debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined,
    operation: () => undefined, usage: () => undefined,
    registerRemoteMachines: () => undefined, getDroppedCount: () => 0,
  };
}

function makeCommit(overrides?: Partial<BareCommitInspection>): BareCommitInspection {
  return {
    sha: "1".repeat(40), authorName: "octocat", authorEmail: VALID_NOREPLY,
    committerName: "octocat", committerEmail: VALID_NOREPLY, message: "feat: clean commit", isMerge: false,
    changedFiles: [{ mode: "100644", path: "src/app.ts", status: "M", sizeBytes: 120, isBinary: false, isLfsPointer: false }],
    ...overrides,
  };
}

function createFakeGitPort(
  commits: readonly BareCommitInspection[],
  pushedBranches: string[],
  remoteDefaultBranch: string | null = "main",
): GitBareRepoPort {
  return {
    fetchBundleFromMachine: () => Promise.resolve({ ok: true, bundleBytes: Buffer.from("fake-bundle") }),
    prepareAndInspectBundle: ({ branch }) =>
      Promise.resolve({
        ok: true,
        prepared: {
          remoteDefaultBranch, bundleHeads: [`refs/heads/${branch}`], headSha: commits[0]?.sha ?? "1".repeat(40),
          commits,
          virtualFiles: [
            {
              locationPrefix: "commit #1 (11111111) metadata",
              lines: commits.map((c, idx) => ({ location: `commit #${String(idx + 1)} message`, text: c.message })),
            },
          ],
          trustedGitleaksConfigPath: null,
          cleanup: () => Promise.resolve(),
          pushStagingRef: ({ branch: target }: { readonly branch: GitBranchName }) => {
            pushedBranches.push(target);
            return Promise.resolve({ ok: true });
          },
        },
      }),
  };
}

const storesToClose: StoragePort[] = [];
afterEach(() => { while (storesToClose.length > 0) storesToClose.pop()?.close(); });

function createHarness(
  commits: readonly BareCommitInspection[] = [makeCommit()],
  opts?: { readonly allowedGitAuthorEmail?: string | undefined; readonly remoteDefaultBranch?: string | null },
) {
  const bundle = createSqliteStoreBundle({ dbFile: ":memory:", backupsDir: "" });
  storesToClose.push(bundle.store);
  bundle.frontGateStore.registerProjectRepo({
    projectId: PROJECT_A, githubRepo: GithubRepoSlugSchema.parse("acme/alpha"),
    remoteUrl: "https://github.com/acme/alpha.git", updatedAt: "2026-12-07T12:00:00.000Z",
  });
  bundle.frontGateStore.registerProjectRepo({
    projectId: PROJECT_B, githubRepo: GithubRepoSlugSchema.parse("acme/beta"),
    remoteUrl: "https://github.com/acme/beta.git", updatedAt: "2026-12-07T12:00:00.000Z",
  });
  const pushedBranches: string[] = [];
  const gitleaksScanner: GitleaksScannerPort = {
    scanVirtualFiles({ files }) {
      const hits: GitleaksLeakHit[] = [];
      for (const vf of files) {
        for (const line of vf.lines) {
          if (line.text.includes(FAKE_SECRET)) hits.push({ category: "secret", location: line.location });
          if (line.text.includes(FAKE_PRIVATE)) hits.push({ category: "private_word", location: line.location });
        }
      }
      return Promise.resolve(hits.length > 0 ? { kind: "leaks", hits } : { kind: "clean" });
    },
  };
  const ownerQuoteMatcher = createOwnerQuoteMatcher();
  const leakScanner = createFiveCategoryLeakScanner({
    gitleaksScanner, ownerQuoteMatcher, homeDir: "/home/virtual-owner",
    hostnames: ["mybox-private"], ownerEmails: ["owner@private-corp.org"],
  });
  const allowedAuthor = opts !== undefined && "allowedGitAuthorEmail" in opts ? opts.allowedGitAuthorEmail : VALID_NOREPLY;
  const service = createFrontGateService({
    store: bundle.frontGateStore, leakScanner, ownerQuoteMatcher,
    gitBareRepo: createFakeGitPort(commits, pushedBranches, opts?.remoteDefaultBranch ?? "main"),
    githubCli: {
      execute: ({ repo, operation }): Promise<GithubExecuteResult> =>
        Promise.resolve({ ok: true, data: { repo, action: operation.action } }),
    },
    researchLibrary: {
      execute: (input): Promise<ResearchExecuteResult> =>
        Promise.resolve({
          ok: true,
          data: input.action === "search" || input.action === "get"
            ? { content: `See http://192.168.10.20:5230/x and http://${["box", "tail1", "ts", "net"].join(".")}/y and https://github.com/acme/alpha` }
            : { name: "memos/123" },
        }),
    },
    logger: createNoopLogger(),
    extraPrivateHosts: ["mybox-private"],
    ...(allowedAuthor !== undefined ? { allowedGitAuthorEmail: allowedAuthor } : {}),
    resolveMachineHcName: (code) => (code === "m2" ? "orca-ai" : "local"),
    now: () => new Date("2026-12-07T12:30:00.000Z"),
  });
  return { frontGateStore: bundle.frontGateStore, service, pushedBranches };
}

it("denies standalone_agent, cross-project access, owner machine m1, worker protected labels, and worker APPROVE", async () => {
  const { service } = createHarness();
  expect(await service.pushCode(STANDALONE_M2, { projectId: PROJECT_A, branch: "feat/x", source: { kind: "machine_repo", machineCode: "m1", repoPath: "/srv" } }))
    .toMatchObject({ ok: false, code: "FORBIDDEN" });
  expect(await service.githubProxy(STANDALONE_M2, { projectId: PROJECT_B, operation: { action: "issue_list" } }))
    .toMatchObject({ ok: false, code: "FORBIDDEN" });
  expect(await service.researchProxy(STANDALONE_M2, { action: "search", query: "hi" }))
    .toMatchObject({ ok: false, code: "FORBIDDEN" });
  expect(await service.githubProxy(ROLE_M2_A, { projectId: PROJECT_B, operation: { action: "issue_list" } }))
    .toMatchObject({ ok: false, code: "FORBIDDEN" });
  expect(await service.pushCode(ROLE_M2_A, { projectId: PROJECT_A, branch: "feat/ok", source: { kind: "machine_repo", machineCode: "m1", repoPath: "/srv/repo" } }))
    .toMatchObject({ ok: false, code: "OWNER_MACHINE_FORBIDDEN_FOR_ROLE" });
  expect(await service.pushCode(ROLE_M1_A, { projectId: PROJECT_A, branch: "feat/ok", source: { kind: "bundle", bundleBase64: "ZGF0YQ==" } }))
    .toMatchObject({ ok: false, code: "OWNER_MACHINE_FORBIDDEN_FOR_ROLE" });

  // Worker role cannot mutate protected labels or APPROVE PRs, and removeLabels is leak-scanned.
  expect(await service.githubProxy(ROLE_M2_A, { projectId: PROJECT_A, operation: { action: "issue_edit", issueNumber: 96, addLabels: ["check-adjustment"] } }))
    .toMatchObject({ ok: false, code: "GITHUB_ACTION_NOT_ALLOWED" });
  expect(await service.githubProxy(ROLE_M2_A, { projectId: PROJECT_A, operation: { action: "issue_edit", issueNumber: 96, removeLabels: ["bug"] } }))
    .toMatchObject({ ok: false, code: "GITHUB_ACTION_NOT_ALLOWED" });
  expect(await service.githubProxy(ROLE_M2_A, { projectId: PROJECT_A, operation: { action: "pr_review", prNumber: 10, event: "APPROVE", body: "lgtm" } }))
    .toMatchObject({ ok: false, code: "GITHUB_ACTION_NOT_ALLOWED" });
  const rmLeak = await service.githubProxy(ROLE_M2_A, { projectId: PROJECT_A, operation: { action: "issue_edit", issueNumber: 96, removeLabels: [FAKE_SECRET] } });
  expect(rmLeak).toMatchObject({ ok: true, output: { outcome: "blocked", allowable: false } });
});

it("enforces single-use atomic approval consumption, findings subset check, and actorScope isolation", async () => {
  const { frontGateStore, service } = createHarness();
  const quoteText = "这条交办人后来新增的原话不能靠旧放行记录顺带放出去";
  const body = `Note mentioning ${FAKE_PRIVATE} and ${quoteText}`;
  const first = await service.githubProxy(ROLE_M2_A, {
    projectId: PROJECT_A, operation: { action: "issue_comment", issueNumber: 96, body },
  });
  expect(first.ok && first.output.outcome === "blocked").toBe(true);
  if (!first.ok || first.output.outcome !== "blocked") return;

  expect(service.approveBlocked(OWNER_CLI_AUTH, { blockId: first.output.blockId, expectedFingerprint: first.output.contentFingerprint }))
    .toMatchObject({ ok: false, code: "BOARD_DEVICE_CREDENTIAL_REQUIRED" });
  expect(service.approveBlocked(OWNER_BOARD_AUTH, { blockId: first.output.blockId, expectedFingerprint: first.output.contentFingerprint }).ok).toBe(true);

  // Another workGroup cannot steal this approval
  const stolen = await service.githubProxy(ROLE_M2_A_OTHER_WG, {
    projectId: PROJECT_A, operation: { action: "issue_comment", issueNumber: 96, body },
  });
  expect(stolen).toMatchObject({ ok: true, output: { outcome: "blocked" } });

  // Adding a new owner quote makes findings a superset of what owner approved -> must re-block!
  service.recordOwnerMessage(quoteText);
  const supersetRetry = await service.githubProxy(ROLE_M2_A, {
    projectId: PROJECT_A, operation: { action: "issue_comment", issueNumber: 96, body },
  });
  expect(supersetRetry).toMatchObject({ ok: true, output: { outcome: "blocked" } });

  // Clean single-use consumption test on fresh item
  const body2 = `Only private ${FAKE_PRIVATE}`;
  const b2 = await service.githubProxy(ROLE_M2_A, { projectId: PROJECT_A, operation: { action: "issue_comment", issueNumber: 96, body: body2 } });
  if (!b2.ok || b2.output.outcome !== "blocked") throw new Error("expected block");
  expect(service.approveBlocked(OWNER_BOARD_AUTH, { blockId: b2.output.blockId, expectedFingerprint: b2.output.contentFingerprint }).ok).toBe(true);
  expect(await service.githubProxy(ROLE_M2_A, { projectId: PROJECT_A, operation: { action: "issue_comment", issueNumber: 96, body: body2 } }))
    .toMatchObject({ ok: true, output: { outcome: "completed", approvedBlockId: b2.output.blockId } });
  expect(frontGateStore.getBlockedItem(b2.output.blockId)?.status).toBe("consumed");
  // Second replay with same body must be blocked again!
  expect(await service.githubProxy(ROLE_M2_A, { projectId: PROJECT_A, operation: { action: "issue_comment", issueNumber: 96, body: body2 } }))
    .toMatchObject({ ok: true, output: { outcome: "blocked" } });
});

it("enforces case-insensitive protected branches, remote default branch, exact owner noreply, and protected paths", async () => {
  // Missing allowedGitAuthorEmail fails closed
  const unconfigured = createHarness([makeCommit()], { allowedGitAuthorEmail: undefined });
  const rUnconf = await unconfigured.service.pushCode(ROLE_M2_A, { projectId: PROJECT_A, branch: "feat/a", source: { kind: "machine_repo", repoPath: "/srv" } });
  expect(rUnconf).toMatchObject({ ok: true, output: { outcome: "blocked", allowable: false } });

  // Case-insensitive MAIN + remote default branch "develop" + other user noreply + release key & acceptance test
  const bad = createHarness([makeCommit({
    authorEmail: "99999+other@users.noreply.github.com",
    committerEmail: "octocat@users.noreply.github.com",
    changedFiles: [
      { mode: "100644", path: RELEASE_PUBLIC_KEY_REPO_PATH, status: "M", sizeBytes: 120, isBinary: false, isLfsPointer: false },
      { mode: "100644", path: "apps/server/src/demo.acceptance.test.ts", status: "M", sizeBytes: 120, isBinary: false, isLfsPointer: false },
      { mode: "160000", path: "submod", status: "A", sizeBytes: 0, isBinary: false, isLfsPointer: false },
      { mode: "100644", path: "asset.bin", status: "A", sizeBytes: 600_000, isBinary: true, isLfsPointer: false },
      { mode: "100644", path: "lfs.dat", status: "A", sizeBytes: 130, isBinary: false, isLfsPointer: true },
    ],
  })], { remoteDefaultBranch: "develop" });

  const pMain = await bad.service.pushCode(ROLE_M2_A, { projectId: PROJECT_A, branch: "MAIN", source: { kind: "machine_repo", repoPath: "/srv" } });
  expect(pMain.ok && pMain.output.outcome === "blocked").toBe(true);
  if (!pMain.ok || pMain.output.outcome !== "blocked") return;
  expect(pMain.output.findings.map((f) => f.category)).toEqual(expect.arrayContaining([
    "git_protected_branch", "git_invalid_author", "git_disallowed_submodule",
    "git_disallowed_lfs", "git_large_binary", "protected_workflow_or_check_config",
  ]));
  // Paths in findings are hashed — raw path never stored
  expect(JSON.stringify(pMain.output.findings)).not.toContain("release-signing.pub.pem");

  const pDev = await createHarness([makeCommit()], { remoteDefaultBranch: "develop" }).service.pushCode(
    ROLE_M2_A, { projectId: PROJECT_A, branch: "DEVELOP", source: { kind: "machine_repo", repoPath: "/srv" } },
  );
  expect(pDev).toMatchObject({ ok: true, output: { outcome: "blocked", allowable: false } });
});

it("computes per-commit noreply accurately and records all pushed commits only after push succeeds", async () => {
  expect(isCommitAllNoreply(makeCommit(), VALID_NOREPLY)).toBe(true);
  expect(isCommitAllNoreply(makeCommit({ authorEmail: "other@example.com" }), VALID_NOREPLY)).toBe(false);
  expect(isCommitAllNoreply(makeCommit({ committerEmail: "99999+other@users.noreply.github.com" }), VALID_NOREPLY)).toBe(false);
  expect(isCommitAllNoreply(makeCommit(), undefined)).toBe(false);

  const sha1 = "a".repeat(40);
  const sha2 = "b".repeat(40);
  const blocked = createHarness([makeCommit({ sha: sha1, message: `secret ${FAKE_SECRET}` })]);
  const blockedRes = await blocked.service.pushCode(ROLE_M2_A, {
    projectId: PROJECT_A, branch: "feat/blocked", source: { kind: "machine_repo", repoPath: "/srv" },
  });
  expect(blockedRes).toMatchObject({ ok: true, output: { outcome: "blocked" } });
  expect(blocked.frontGateStore.listPushedCommitsByShas({ projectId: PROJECT_A, commitShas: [sha1] })).toEqual([]);

  const allowed = createHarness([makeCommit({ sha: sha1 }), makeCommit({ sha: sha2 })]);
  const pushedRes = await allowed.service.pushCode(ROLE_M2_A, {
    projectId: PROJECT_A, branch: "feat/two-commits", source: { kind: "machine_repo", repoPath: "/srv" },
  });
  expect(pushedRes).toMatchObject({ ok: true, output: { outcome: "pushed", pushedCommitCount: 2 } });
  const recorded = allowed.frontGateStore.listPushedCommitsByShas({ projectId: PROJECT_A, commitShas: [sha1, sha2] });
  expect(recorded.map((r) => [r.commitSha, r.allNoreply])).toEqual([
    [sha1, true],
    [sha2, true],
  ]);
});
