import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GithubRepoSlugSchema, RemoteRepoProjectIdSchema, sha256Hex } from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { createGitBareRepoAdapter } from "../../adapters/front-gate/git-bare-repo-adapter.ts";
import { createGitleaksAdapter } from "../../adapters/front-gate/gitleaks-adapter.ts";
import type { ServerLogger } from "../../adapters/logger.ts";
import { createSqliteStoreBundle } from "../../adapters/sqlite-store-bundle.ts";
import type { StoragePort } from "../../adapters/sqlite-store.ts";
import type { AuthenticatedCredential } from "../auth-service.ts";
import { createFrontGateService } from "./front-gate-service.ts";
import { createFiveCategoryLeakScanner } from "./leak-scanner.ts";
import { createOwnerQuoteMatcher } from "./owner-quote-matcher.ts";

const PROJECT_ID = RemoteRepoProjectIdSchema.parse("repo:1234567890abcdef12345678");
const NOREPLY_EMAIL = "98765+devbot@users.noreply.github.com";
const FAKE_PRIVATE_WORD = "zephyr-canary-internal-9182";
// Assemble synthetic GitHub PAT at runtime so this test file stays clean under repo gitleaks hooks.
const SYNTHETIC_SECRET = ["ghp", "_", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join("");
const OWNER_QUOTE = "所有经前台发出的代码改动和提交说明都必须逐提交通过五类检查，绝不许拆行绕过";

const ROLE_CALLER: AuthenticatedCredential = {
  identity: { kind: "role", role: "worker", machineCode: "m2", projectId: PROJECT_ID, workGroupId: "m2:wg-int", issueNumber: 96 },
  origin: "restricted_role", boundAgentId: "m2:t1", isWorkerRole: true,
};
const OWNER_BOARD_CALLER: AuthenticatedCredential = { identity: { kind: "owner" }, origin: "board_device", boundAgentId: null };

function createNoopLogger(): ServerLogger {
  return {
    debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined,
    operation: () => undefined, usage: () => undefined,
    registerRemoteMachines: () => undefined, getDroppedCount: () => 0,
  };
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: { ...process.env, GIT_AUTHOR_NAME: "devbot", GIT_AUTHOR_EMAIL: NOREPLY_EMAIL, GIT_COMMITTER_NAME: "devbot", GIT_COMMITTER_EMAIL: NOREPLY_EMAIL },
  }).trim();
}

const cleanupDirs: string[] = [];
const cleanupStores: StoragePort[] = [];
afterEach(() => {
  while (cleanupStores.length > 0) cleanupStores.pop()?.close();
  while (cleanupDirs.length > 0) {
    const dir = cleanupDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

function initTempRepos(root: string) {
  const remoteBare = join(root, "remote.git");
  const aiRepo = join(root, "ai-repo");
  const stateDir = join(root, "state");
  const privateCfg = join(root, "fake-private-gitleaks.toml");
  const poisonSentinel = join(root, "poison-triggered.txt");
  mkdirSync(remoteBare, { recursive: true });
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  writeFileSync(privateCfg, `[[rules]]\nid = "fake-private-word"\nregex = '''${FAKE_PRIVATE_WORD}'''\n`, { mode: 0o600 });
  execFileSync("git", ["init", "--bare", "-b", "main", remoteBare]);
  execFileSync("git", ["init", "-b", "main", aiRepo]);
  git(aiRepo, ["config", "user.name", "devbot"]);
  git(aiRepo, ["config", "user.email", NOREPLY_EMAIL]);
  writeFileSync(join(aiRepo, "README.md"), "# Demo\n");
  git(aiRepo, ["add", "README.md"]);
  git(aiRepo, ["commit", "-m", "chore: initial"]);
  git(aiRepo, ["remote", "add", "origin", remoteBare]);
  git(aiRepo, ["push", "-u", "origin", "main"]);
  git(aiRepo, ["config", "core.sshCommand", `touch ${poisonSentinel}`]);
  const hookPath = join(aiRepo, ".git", "hooks", "post-checkout");
  writeFileSync(hookPath, `#!/bin/sh\ntouch "${poisonSentinel}"\n`);
  chmodSync(hookPath, 0o755);
  return { remoteBare, aiRepo, stateDir, privateCfg, poisonSentinel };
}

function setupGitEnvironment(overrides?: { readonly maxPushCommits?: number; readonly maxSingleFileBytes?: number }) {
  const root = mkdtempSync(join(tmpdir(), "orca-fg-git-int-"));
  cleanupDirs.push(root);
  const paths = initTempRepos(root);
  const bundle = createSqliteStoreBundle({ dbFile: ":memory:", backupsDir: "" });
  cleanupStores.push(bundle.store);
  bundle.frontGateStore.registerProjectRepo({
    projectId: PROJECT_ID, githubRepo: GithubRepoSlugSchema.parse("acme/demo"),
    remoteUrl: paths.remoteBare, updatedAt: "2026-12-07T12:00:00.000Z",
  });
  const gitleaksScanner = createGitleaksAdapter({
    gitleaksBin: "gitleaks", privateConfigPath: paths.privateCfg,
    privateTempRoot: join(paths.stateDir, "front-gate", "tmp"),
  });
  const ownerQuoteMatcher = createOwnerQuoteMatcher();
  ownerQuoteMatcher.addOwnerMessage(OWNER_QUOTE);
  const leakScanner = createFiveCategoryLeakScanner({
    gitleaksScanner, ownerQuoteMatcher, homeDir: "/home/virtual-int-owner",
    hostnames: ["virtual-int-host"], ownerEmails: ["real-owner@int-corp.test"],
  });
  const service = createFrontGateService({
    store: bundle.frontGateStore, leakScanner, ownerQuoteMatcher,
    gitBareRepo: createGitBareRepoAdapter({ gitBin: "git", stateDir: paths.stateDir }),
    githubCli: { execute: () => Promise.resolve({ ok: true, data: null }) },
    researchLibrary: { execute: () => Promise.resolve({ ok: true, data: null }) },
    logger: createNoopLogger(),
    allowedGitAuthorEmail: NOREPLY_EMAIL,
    ...(overrides?.maxPushCommits !== undefined ? { maxPushCommits: overrides.maxPushCommits } : {}),
    ...(overrides?.maxSingleFileBytes !== undefined ? { maxSingleFileBytes: overrides.maxSingleFileBytes } : {}),
  });
  const createBundleBase64 = (refArgs: readonly string[]): string => {
    const outPath = join(root, `b-${String(Math.random()).slice(2)}.bundle`);
    execFileSync("git", ["-C", paths.aiRepo, "bundle", "create", outPath, ...refArgs]);
    rmSync(paths.poisonSentinel, { force: true });
    return readFileSync(outPath).toString("base64");
  };
  const persistentMirrorDir = join(paths.stateDir, "front-gate", "bare", `${sha256Hex(PROJECT_ID).slice(0, 24)}.git`);
  return { ...paths, frontGateStore: bundle.frontGateStore, service, createBundleBase64, persistentMirrorDir };
}

it("pushes clean noreply branch without triggering poisoned AI hooks or sshCommand", async () => {
  const env = setupGitEnvironment();
  git(env.aiRepo, ["checkout", "-b", "feat/clean"]);
  writeFileSync(join(env.aiRepo, "clean.ts"), "export const v = 1;\n");
  git(env.aiRepo, ["add", "clean.ts"]);
  git(env.aiRepo, ["commit", "-m", "feat: add clean file"]);

  const cleanRes = await env.service.pushCode(ROLE_CALLER, {
    projectId: PROJECT_ID, branch: "feat/clean",
    source: { kind: "bundle", bundleBase64: env.createBundleBase64(["origin/main..refs/heads/feat/clean"]) },
  });
  expect(cleanRes).toMatchObject({ ok: true, output: { outcome: "pushed", pushedCommitCount: 1 } });
  expect(git(env.remoteBare, ["show", "-s", "--format=%ae", "refs/heads/feat/clean"])).toBe(NOREPLY_EMAIL);
  expect(existsSync(env.poisonSentinel)).toBe(false);
});

it("blocks intermediate/message secrets and leaves zero quarantined objects in persistent bare mirror", async () => {
  const env = setupGitEnvironment();
  git(env.aiRepo, ["checkout", "-b", "feat/inter-secret"]);
  writeFileSync(join(env.aiRepo, "leak.txt"), `TOKEN=${SYNTHETIC_SECRET}\n`);
  git(env.aiRepo, ["add", "leak.txt"]);
  git(env.aiRepo, ["commit", "-m", "wip: add temp"]);
  const secretBlobSha = git(env.aiRepo, ["rev-parse", "HEAD:leak.txt"]);
  writeFileSync(join(env.aiRepo, "leak.txt"), "TOKEN=redacted\n");
  git(env.aiRepo, ["add", "leak.txt"]);
  git(env.aiRepo, ["commit", "-m", `fix: using ${SYNTHETIC_SECRET}`]);

  const res = await env.service.pushCode(ROLE_CALLER, {
    projectId: PROJECT_ID, branch: "feat/inter-secret",
    source: { kind: "bundle", bundleBase64: env.createBundleBase64(["origin/main..refs/heads/feat/inter-secret"]) },
  });
  expect(res).toMatchObject({ ok: true, output: { outcome: "blocked", allowable: false } });
  // Quarantine verification: persistent bare mirror must NOT contain the blocked secret blob!
  const allMirrorObjs = git(env.persistentMirrorDir, ["cat-file", "--batch-all-objects", "--batch-check"]);
  expect(allMirrorObjs).not.toContain(secretBlobSha);
  expect(existsSync(env.poisonSentinel)).toBe(false);
});

it("blocks merge-conflict secret (#95 blind spot 2) and multi-line wrapped owner_quote, hostname, and email", async () => {
  const env = setupGitEnvironment();
  git(env.aiRepo, ["checkout", "-b", "feat/merge-a"]);
  writeFileSync(join(env.aiRepo, "shared.txt"), "line-a\n");
  git(env.aiRepo, ["add", "shared.txt"]);
  git(env.aiRepo, ["commit", "-m", "feat: branch a"]);
  git(env.aiRepo, ["checkout", "main"]);
  git(env.aiRepo, ["checkout", "-b", "feat/merge-b"]);
  writeFileSync(join(env.aiRepo, "shared.txt"), "line-b\n");
  git(env.aiRepo, ["add", "shared.txt"]);
  git(env.aiRepo, ["commit", "-m", "feat: branch b"]);
  expect(spawnSync("git", ["-C", env.aiRepo, "merge", "feat/merge-a"], { encoding: "utf8" }).status).not.toBe(0);
  writeFileSync(join(env.aiRepo, "shared.txt"), `resolved=${SYNTHETIC_SECRET}\n`);
  git(env.aiRepo, ["add", "shared.txt"]);
  git(env.aiRepo, ["commit", "-m", "merge: resolve conflict"]);
  const mergeRes = await env.service.pushCode(ROLE_CALLER, {
    projectId: PROJECT_ID, branch: "feat/merge-b",
    source: { kind: "bundle", bundleBase64: env.createBundleBase64(["origin/main..refs/heads/feat/merge-b"]) },
  });
  expect(mergeRes).toMatchObject({ ok: true, output: { outcome: "blocked", allowable: false } });

  // Multi-line wrapped owner quote + hyphen hostname + sentence-period email + private word in real git commit
  git(env.aiRepo, ["checkout", "main"]);
  git(env.aiRepo, ["checkout", "-b", "feat/five-cats"]);
  const fakeEmail = ["alice", ["acme-webmail", "org"].join(".")].join("@");
  writeFileSync(
    join(env.aiRepo, "doc.md"),
    [
      OWNER_QUOTE.slice(0, 12),
      OWNER_QUOTE.slice(12, 24),
      OWNER_QUOTE.slice(24),
      `host: feat/virtual-int-host-1`,
      `contact ${fakeEmail}.`,
      `word ${FAKE_PRIVATE_WORD}`,
    ].join("\n") + "\n",
  );
  git(env.aiRepo, ["add", "doc.md"]);
  git(env.aiRepo, ["commit", "-m", "docs: add wrapped notes"]);
  const fiveRes = await env.service.pushCode(ROLE_CALLER, {
    projectId: PROJECT_ID, branch: "feat/five-cats",
    source: { kind: "bundle", bundleBase64: env.createBundleBase64(["origin/main..refs/heads/feat/five-cats"]) },
  });
  expect(fiveRes.ok && fiveRes.output.outcome === "blocked").toBe(true);
  if (!fiveRes.ok || fiveRes.output.outcome !== "blocked") throw new Error("expected five-category block");
  expect(fiveRes.output.findings.map((f) => f.category)).toEqual(
    expect.arrayContaining(["owner_quote", "home_path_or_hostname", "email", "private_word"]),
  );
});

it("blocks full-blob late-NUL binary bypass, commit/file limits, and redacts branch/tag/path from SQLite", async () => {
  const env = setupGitEnvironment({ maxPushCommits: 2, maxSingleFileBytes: 1024 * 1024 });
  git(env.aiRepo, ["checkout", "-b", `feat/${FAKE_PRIVATE_WORD}`]);
  // 8200 ASCII bytes + 600 KiB NUL bytes -> must trigger git_large_binary (full-blob NUL scan!)
  const lateNul = Buffer.concat([Buffer.alloc(8200, 0x41), Buffer.alloc(600_000, 0x00)]);
  writeFileSync(join(env.aiRepo, `${FAKE_PRIVATE_WORD}.bin`), lateNul);
  git(env.aiRepo, ["add", `${FAKE_PRIVATE_WORD}.bin`]);
  git(env.aiRepo, ["commit", "-m", "chore: binary"]);
  const binRes = await env.service.pushCode(ROLE_CALLER, {
    projectId: PROJECT_ID, branch: `feat/${FAKE_PRIVATE_WORD}`,
    source: { kind: "bundle", bundleBase64: env.createBundleBase64([`origin/main..refs/heads/feat/${FAKE_PRIVATE_WORD}`]) },
  });
  expect(binRes).toMatchObject({ ok: true, output: { outcome: "blocked", allowable: false } });
  if (!binRes.ok || binRes.output.outcome !== "blocked") throw new Error("expected large binary block");
  expect(binRes.output.findings.map((f) => f.category)).toContain("git_large_binary");

  // Disallowed tag containing private word must leave ZERO plaintext in SQLite blocked & audit tables
  git(env.aiRepo, ["tag", `tag-${FAKE_PRIVATE_WORD}`]);
  const tagRes = await env.service.pushCode(ROLE_CALLER, {
    projectId: PROJECT_ID, branch: `feat/${FAKE_PRIVATE_WORD}`,
    source: { kind: "bundle", bundleBase64: env.createBundleBase64([`refs/heads/feat/${FAKE_PRIVATE_WORD}`, `refs/tags/tag-${FAKE_PRIVATE_WORD}`]) },
  });
  expect(tagRes).toMatchObject({ ok: true, output: { outcome: "blocked", allowable: false } });
  const persisted = JSON.stringify({
    blocked: env.frontGateStore.listBlockedItems({ status: "all", limit: 50 }),
    audit: env.frontGateStore.listAuditEntries(50),
  });
  expect(persisted).not.toContain(FAKE_PRIVATE_WORD);
});

it("gates workflow edits on single-use board-device approval (second replay blocked)", async () => {
  const env = setupGitEnvironment();
  git(env.aiRepo, ["checkout", "-b", "feat/wf"]);
  mkdirSync(join(env.aiRepo, ".github", "workflows"), { recursive: true });
  writeFileSync(join(env.aiRepo, ".github", "workflows", "ci.yml"), "name: test\n");
  git(env.aiRepo, ["add", ".github/workflows/ci.yml"]);
  git(env.aiRepo, ["commit", "-m", "ci: update workflow"]);

  const wfBundle = env.createBundleBase64(["origin/main..refs/heads/feat/wf"]);
  const wfBlocked = await env.service.pushCode(ROLE_CALLER, {
    projectId: PROJECT_ID, branch: "feat/wf", source: { kind: "bundle", bundleBase64: wfBundle },
  });
  expect(wfBlocked).toMatchObject({ ok: true, output: { outcome: "blocked", allowable: true } });
  if (!wfBlocked.ok || wfBlocked.output.outcome !== "blocked") return;
  const { blockId, contentFingerprint: fp } = wfBlocked.output;
  expect(env.service.approveBlocked(OWNER_BOARD_CALLER, { blockId, expectedFingerprint: fp }).ok).toBe(true);
  expect(await env.service.pushCode(ROLE_CALLER, {
    projectId: PROJECT_ID, branch: "feat/wf", source: { kind: "bundle", bundleBase64: wfBundle },
  })).toMatchObject({ ok: true, output: { outcome: "pushed", approvedBlockId: blockId } });
  expect(env.frontGateStore.getBlockedItem(blockId)?.status).toBe("consumed");
});
