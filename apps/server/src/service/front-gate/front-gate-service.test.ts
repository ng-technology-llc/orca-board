import {
  GithubRepoSlugSchema,
  RemoteRepoProjectIdSchema,
  type GitBranchName,
  type ProjectId,
} from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import type {
  BareCommitInspection,
  GitBareRepoPort,
  GithubExecuteResult,
  GitleaksScannerPort,
  ResearchExecuteResult,
} from "../../adapters/front-gate/outbound-types.ts";
import type { ServerLogger } from "../../adapters/logger.ts";
import { createSqliteStore, type StoragePort } from "../../adapters/sqlite-store.ts";
import type { AuthenticatedCredential } from "../auth-service.ts";
import { createFrontGateService } from "./front-gate-service.ts";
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
  origin: "restricted_role", boundAgentId: "m2:t1",
};
const ROLE_M1_A: AuthenticatedCredential = {
  identity: { kind: "role", role: "worker", machineCode: "m1", projectId: PROJECT_A, workGroupId: "m1:wg-alpha", issueNumber: 96 },
  origin: "restricted_role", boundAgentId: "m1:t1",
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
    addedLines: [{ location: "commit:1111111:src/app.ts:1", text: "export const ok = true;" }],
    ...overrides,
  };
}

function createFakeGitPort(commits: readonly BareCommitInspection[], pushedBranches: string[]): GitBareRepoPort {
  return {
    fetchBundleFromMachine: () => Promise.resolve({ ok: true, bundleBytes: Buffer.from("fake-bundle") }),
    prepareAndInspectBundle: ({ branch }) =>
      Promise.resolve({
        ok: true,
        prepared: {
          bareRepoDir: "/virtual/bare.git", stagingRef: "refs/orca-staging/1",
          bundleHeads: [`refs/heads/${branch}`], headSha: commits[commits.length - 1]?.sha ?? "0".repeat(40),
          commits, cleanup: () => Promise.resolve(),
          pushStagingRef: ({ branch: b }: { readonly branch: GitBranchName }) => {
            pushedBranches.push(b);
            return Promise.resolve({ ok: true });
          },
        },
      }),
  };
}

const storesToClose: StoragePort[] = [];
afterEach(() => {
  while (storesToClose.length > 0) storesToClose.pop()?.close();
});

function createHarness(commits: readonly BareCommitInspection[] = [makeCommit()]) {
  const store = createSqliteStore({ dbFile: ":memory:", backupsDir: "" });
  storesToClose.push(store);
  store.frontGate.registerProjectRepo({
    projectId: PROJECT_A, githubRepo: GithubRepoSlugSchema.parse("acme/alpha"),
    remoteUrl: "https://github.com/acme/alpha.git", updatedAt: "2026-12-07T12:00:00.000Z",
  });
  store.frontGate.registerProjectRepo({
    projectId: PROJECT_B, githubRepo: GithubRepoSlugSchema.parse("acme/beta"),
    remoteUrl: "https://github.com/acme/beta.git", updatedAt: "2026-12-07T12:00:00.000Z",
  });
  const pushedBranches: string[] = [];
  const gitleaksScanner: GitleaksScannerPort = {
    scanLabeledLines({ lines, mode }) {
      const needle = mode === "secret" ? FAKE_SECRET : FAKE_PRIVATE;
      const hits = lines.filter((l) => l.text.includes(needle)).map((l) => ({ location: l.location }));
      return Promise.resolve(hits.length > 0 ? { kind: "leaks", hits } : { kind: "clean" });
    },
    scanBareRepoCommits: () => Promise.resolve({ kind: "clean" }),
  };
  const ownerQuoteMatcher = createOwnerQuoteMatcher();
  const leakScanner = createFiveCategoryLeakScanner({
    gitleaksScanner, ownerQuoteMatcher, homeDir: "/home/virtual-owner",
    hostnames: ["mybox-private"], ownerEmails: ["owner@private-corp.org"],
  });
  const service = createFrontGateService({
    store: store.frontGate, leakScanner, ownerQuoteMatcher,
    gitBareRepo: createFakeGitPort(commits, pushedBranches),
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
    resolveMachineHcName: (code) => (code === "m2" ? "orca-ai" : "local"),
    now: () => new Date("2026-12-07T12:30:00.000Z"),
  });
  return { store, service, pushedBranches };
}

it("blocks private_word, forbids CLI/role approval, approves via board_device on exact fingerprint, and stores zero content", async () => {
  const h = createHarness();
  const body = `Discussing ${FAKE_PRIVATE} rollout`;
  const first = await h.service.githubProxy(ROLE_M2_A, {
    projectId: PROJECT_A, operation: { action: "issue_comment", issueNumber: 96, body },
  });
  expect(first.ok).toBe(true);
  if (!first.ok || first.output.outcome !== "blocked") throw new Error("expected blocked");
  expect(first.output.allowable).toBe(true);
  expect(JSON.stringify(h.service.listBlocked({ status: "all" }))).not.toContain(FAKE_PRIVATE);
  expect(JSON.stringify(h.store.frontGate.listAuditEntries(20))).not.toContain(FAKE_PRIVATE);

  expect(h.service.approveBlocked(OWNER_CLI_AUTH, { blockId: first.output.blockId, expectedFingerprint: first.output.contentFingerprint }))
    .toEqual({ ok: false, code: "BOARD_DEVICE_CREDENTIAL_REQUIRED", procedure: "frontGate.approveBlocked" });
  expect(h.service.approveBlocked(ROLE_M2_A, { blockId: first.output.blockId, expectedFingerprint: first.output.contentFingerprint }))
    .toMatchObject({ ok: false, code: "FORBIDDEN" });
  expect(h.service.approveBlocked(OWNER_BOARD_AUTH, { blockId: first.output.blockId, expectedFingerprint: first.output.contentFingerprint }).ok)
    .toBe(true);

  expect(await h.service.githubProxy(ROLE_M2_A, { projectId: PROJECT_A, operation: { action: "issue_comment", issueNumber: 96, body } }))
    .toMatchObject({ ok: true, output: { outcome: "completed", approvedBlockId: first.output.blockId } });
  expect(await h.service.githubProxy(ROLE_M2_A, { projectId: PROJECT_A, operation: { action: "issue_comment", issueNumber: 96, body: `${body}!` } }))
    .toMatchObject({ ok: true, output: { outcome: "blocked" } });
});

it("refuses approval on any blocked item containing secret and scrubs internal addresses on research read", async () => {
  const h = createHarness();
  const res = await h.service.researchProxy(ROLE_M2_A, { action: "create", content: `Key: ${FAKE_SECRET}`, visibility: "PROTECTED" });
  expect(res.ok).toBe(true);
  if (!res.ok || res.output.outcome !== "blocked") throw new Error("expected blocked");
  expect(res.output.allowable).toBe(false);
  expect(h.service.approveBlocked(OWNER_BOARD_AUTH, { blockId: res.output.blockId, expectedFingerprint: res.output.contentFingerprint }))
    .toMatchObject({ ok: false, code: "FRONT_GATE_APPROVAL_FORBIDDEN" });
  expect(JSON.stringify(h.store.frontGate.listAuditEntries(20))).not.toContain(FAKE_SECRET);

  const read = await h.service.researchProxy(ROLE_M2_A, { action: "search", query: "notes" });
  expect(read.ok).toBe(true);
  if (!read.ok || read.output.outcome !== "completed") throw new Error("expected completed");
  const text = JSON.stringify(read.output.data);
  expect(text).not.toContain("192.168.10.20");
  expect(text).not.toContain("ts.net");
  expect(text).toContain("https://github.com/acme/alpha");
});

it("locks role credentials to bound project and blocks touching owner machine m1", async () => {
  const h = createHarness();
  expect(await h.service.githubProxy(ROLE_M2_A, { projectId: PROJECT_B, operation: { action: "issue_list" } }))
    .toMatchObject({ ok: false, code: "FORBIDDEN" });
  expect(await h.service.githubProxy(ROLE_M2_A, { projectId: PROJECT_A, operation: { action: "issue_list" } }))
    .toMatchObject({ ok: true, output: { outcome: "completed", repo: "acme/alpha" } });
  expect(await h.service.pushCode(ROLE_M2_A, { projectId: PROJECT_A, branch: "feat/t", source: { kind: "machine_repo", machineCode: "m1", repoPath: "/srv/repo" } }))
    .toEqual({ ok: false, code: "OWNER_MACHINE_FORBIDDEN_FOR_ROLE", machineCode: "m1" });
  expect(await h.service.pushCode(ROLE_M1_A, { projectId: PROJECT_A, branch: "feat/t", source: { kind: "bundle", bundleBase64: Buffer.from("x").toString("base64") } }))
    .toEqual({ ok: false, code: "OWNER_MACHINE_FORBIDDEN_FOR_ROLE", machineCode: "m1" });
});

it("gates workflow edits on owner approval and hard-blocks protected branch, bad author, submodule, LFS, and large binary", async () => {
  const wf = createHarness([makeCommit({
    changedFiles: [{ mode: "100644", path: ".github/workflows/ci.yml", status: "M", sizeBytes: 200, isBinary: false, isLfsPointer: false }],
  })]);
  const p1 = await wf.service.pushCode(ROLE_M2_A, { projectId: PROJECT_A, branch: "feat/wf", source: { kind: "machine_repo", repoPath: "/srv/ai" } });
  expect(p1.ok).toBe(true);
  if (!p1.ok || p1.output.outcome !== "blocked") throw new Error("expected workflow block");
  expect(p1.output.allowable).toBe(true);
  expect(wf.service.approveBlocked(OWNER_BOARD_AUTH, { blockId: p1.output.blockId, expectedFingerprint: p1.output.contentFingerprint }).ok).toBe(true);
  expect(await wf.service.pushCode(ROLE_M2_A, { projectId: PROJECT_A, branch: "feat/wf", source: { kind: "machine_repo", repoPath: "/srv/ai" } }))
    .toMatchObject({ ok: true, output: { outcome: "pushed", approvedBlockId: p1.output.blockId } });

  const bad = createHarness([makeCommit({
    authorEmail: ["spoofed", ["acme-webmail", "org"].join(".")].join("@"),
    changedFiles: [
      { mode: "160000", path: "submod", status: "A", sizeBytes: 0, isBinary: false, isLfsPointer: false },
      { mode: "100644", path: "asset.bin", status: "A", sizeBytes: 600_000, isBinary: true, isLfsPointer: false },
      { mode: "100644", path: "lfs.dat", status: "A", sizeBytes: 130, isBinary: false, isLfsPointer: true },
    ],
  })]);
  const pBad = await bad.service.pushCode(ROLE_M2_A, { projectId: PROJECT_A, branch: "main", source: { kind: "machine_repo", repoPath: "/srv/ai" } });
  expect(pBad.ok).toBe(true);
  if (!pBad.ok || pBad.output.outcome !== "blocked") throw new Error("expected bad push block");
  expect(pBad.output.allowable).toBe(false);
  const cats = pBad.output.findings.map((f) => f.category);
  expect(cats).toEqual(expect.arrayContaining(["git_protected_branch", "git_invalid_author", "git_disallowed_submodule", "git_disallowed_lfs", "git_large_binary"]));
});
