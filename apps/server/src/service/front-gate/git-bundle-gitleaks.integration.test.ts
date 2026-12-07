import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GithubRepoSlugSchema, RemoteRepoProjectIdSchema } from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { createGitBareRepoAdapter } from "../../adapters/front-gate/git-bare-repo-adapter.ts";
import { createGitleaksAdapter } from "../../adapters/front-gate/gitleaks-adapter.ts";
import type { ServerLogger } from "../../adapters/logger.ts";
import { createSqliteStore, type StoragePort } from "../../adapters/sqlite-store.ts";
import type { AuthenticatedCredential } from "../auth-service.ts";
import { createFrontGateService } from "./front-gate-service.ts";
import { createFiveCategoryLeakScanner } from "./leak-scanner.ts";
import { createOwnerQuoteMatcher } from "./owner-quote-matcher.ts";

const PROJECT_ID = RemoteRepoProjectIdSchema.parse("repo:1234567890abcdef12345678");
const NOREPLY_EMAIL = "98765+devbot@users.noreply.github.com";
const FAKE_PRIVATE_WORD = "zephyr-canary-internal-9182";
// Assemble synthetic GitHub PAT at runtime so this test file stays clean under repo gitleaks hooks.
const SYNTHETIC_SECRET = ["ghp", "_", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join("");

const ROLE_CALLER: AuthenticatedCredential = {
  identity: {
    kind: "role", role: "worker", machineCode: "m2",
    projectId: PROJECT_ID, workGroupId: "m2:wg-int", issueNumber: 96,
  },
  origin: "restricted_role",
  boundAgentId: "m2:t1",
};
const OWNER_BOARD_CALLER: AuthenticatedCredential = {
  identity: { kind: "owner" },
  origin: "board_device",
  boundAgentId: null,
};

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
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "devbot", GIT_AUTHOR_EMAIL: NOREPLY_EMAIL,
      GIT_COMMITTER_NAME: "devbot", GIT_COMMITTER_EMAIL: NOREPLY_EMAIL,
    },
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

function initTempRepos(root: string): {
  readonly remoteBare: string; readonly aiRepo: string; readonly stateDir: string;
  readonly privateCfg: string; readonly poisonSentinel: string;
} {
  const remoteBare = join(root, "remote.git");
  const aiRepo = join(root, "ai-repo");
  const stateDir = join(root, "state");
  const privateCfg = join(root, "fake-private-gitleaks.toml");
  const poisonSentinel = join(root, "poison-triggered.txt");
  mkdirSync(remoteBare, { recursive: true });
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  writeFileSync(
    privateCfg,
    `[[rules]]\nid = "fake-private-word"\nregex = '''${FAKE_PRIVATE_WORD}'''\n`,
    { mode: 0o600 },
  );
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

function setupGitEnvironment() {
  const root = mkdtempSync(join(tmpdir(), "orca-fg-git-int-"));
  cleanupDirs.push(root);
  const paths = initTempRepos(root);
  const store = createSqliteStore({ dbFile: ":memory:", backupsDir: "" });
  cleanupStores.push(store);
  store.frontGate.registerProjectRepo({
    projectId: PROJECT_ID, githubRepo: GithubRepoSlugSchema.parse("acme/demo"),
    remoteUrl: paths.remoteBare, updatedAt: "2026-12-07T12:00:00.000Z",
  });
  const gitleaksScanner = createGitleaksAdapter({
    gitleaksBin: "gitleaks", privateConfigPath: paths.privateCfg,
    privateTempRoot: join(paths.stateDir, "front-gate", "tmp"),
  });
  const ownerQuoteMatcher = createOwnerQuoteMatcher();
  const leakScanner = createFiveCategoryLeakScanner({
    gitleaksScanner, ownerQuoteMatcher, homeDir: "/home/virtual-int-owner",
    hostnames: ["virtual-int-host"], ownerEmails: ["real-owner@int-corp.test"],
  });
  const service = createFrontGateService({
    store: store.frontGate, leakScanner, ownerQuoteMatcher,
    gitBareRepo: createGitBareRepoAdapter({ gitBin: "git", stateDir: paths.stateDir }),
    githubCli: { execute: () => Promise.resolve({ ok: true, data: null }) },
    researchLibrary: { execute: () => Promise.resolve({ ok: true, data: null }) },
    logger: createNoopLogger(),
  });
  const createBundleBase64 = (refArgs: readonly string[]): string => {
    const outPath = join(root, `b-${String(Math.random()).slice(2)}.bundle`);
    execFileSync("git", ["-C", paths.aiRepo, "bundle", "create", outPath, ...refArgs]);
    rmSync(paths.poisonSentinel, { force: true });
    return readFileSync(outPath).toString("base64");
  };
  return { ...paths, store, service, createBundleBase64 };
}

it("pushes clean noreply branch without triggering poisoned AI repo hooks or sshCommand", async () => {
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

it("blocks intermediate-commit and commit-message secrets (#95 blind spot 1)", async () => {
  const env = setupGitEnvironment();
  git(env.aiRepo, ["checkout", "-b", "feat/inter-secret"]);
  writeFileSync(join(env.aiRepo, "leak.txt"), `TOKEN=${SYNTHETIC_SECRET}\n`);
  git(env.aiRepo, ["add", "leak.txt"]);
  git(env.aiRepo, ["commit", "-m", "wip: add temp"]);
  writeFileSync(join(env.aiRepo, "leak.txt"), "TOKEN=redacted\n");
  git(env.aiRepo, ["add", "leak.txt"]);
  git(env.aiRepo, ["commit", "-m", "chore: remove temp"]);
  const interRes = await env.service.pushCode(ROLE_CALLER, {
    projectId: PROJECT_ID, branch: "feat/inter-secret",
    source: { kind: "bundle", bundleBase64: env.createBundleBase64(["origin/main..refs/heads/feat/inter-secret"]) },
  });
  expect(interRes).toMatchObject({ ok: true, output: { outcome: "blocked", allowable: false } });
  expect(interRes.ok && interRes.output.outcome === "blocked" ? interRes.output.findings.map((f) => f.category) : []).toContain("secret");

  git(env.aiRepo, ["checkout", "main"]);
  git(env.aiRepo, ["checkout", "-b", "feat/msg-secret"]);
  writeFileSync(join(env.aiRepo, "ok.txt"), "hello\n");
  git(env.aiRepo, ["add", "ok.txt"]);
  git(env.aiRepo, ["commit", "-m", `fix: using ${SYNTHETIC_SECRET}`]);
  const msgRes = await env.service.pushCode(ROLE_CALLER, {
    projectId: PROJECT_ID, branch: "feat/msg-secret",
    source: { kind: "bundle", bundleBase64: env.createBundleBase64(["origin/main..refs/heads/feat/msg-secret"]) },
  });
  expect(msgRes).toMatchObject({ ok: true, output: { outcome: "blocked", allowable: false } });
  expect(msgRes.ok && msgRes.output.outcome === "blocked" ? msgRes.output.findings.map((f) => f.category) : []).toContain("secret");
  expect(existsSync(env.poisonSentinel)).toBe(false);
});

it("blocks merge-conflict secret introduced in merge commit (#95 blind spot 2)", async () => {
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
  const mergeAttempt = spawnSync("git", ["-C", env.aiRepo, "merge", "feat/merge-a"], { encoding: "utf8" });
  expect(mergeAttempt.status).not.toBe(0);
  writeFileSync(join(env.aiRepo, "shared.txt"), `resolved=${SYNTHETIC_SECRET}\n`);
  git(env.aiRepo, ["add", "shared.txt"]);
  git(env.aiRepo, ["commit", "-m", "merge: resolve conflict"]);

  const mergeRes = await env.service.pushCode(ROLE_CALLER, {
    projectId: PROJECT_ID, branch: "feat/merge-b",
    source: { kind: "bundle", bundleBase64: env.createBundleBase64(["origin/main..refs/heads/feat/merge-b"]) },
  });
  expect(mergeRes).toMatchObject({ ok: true, output: { outcome: "blocked", allowable: false } });
  expect(mergeRes.ok && mergeRes.output.outcome === "blocked" ? mergeRes.output.findings.map((f) => f.category) : []).toContain("secret");
  expect(existsSync(env.poisonSentinel)).toBe(false);
});

it("blocks fake private words without persisting text and rejects tags in bundle", async () => {
  const env = setupGitEnvironment();
  git(env.aiRepo, ["checkout", "-b", "feat/priv"]);
  writeFileSync(join(env.aiRepo, "note.md"), `ref ${FAKE_PRIVATE_WORD}\n`);
  git(env.aiRepo, ["add", "note.md"]);
  git(env.aiRepo, ["commit", "-m", "docs: add note"]);

  const privRes = await env.service.pushCode(ROLE_CALLER, {
    projectId: PROJECT_ID, branch: "feat/priv",
    source: { kind: "bundle", bundleBase64: env.createBundleBase64(["origin/main..refs/heads/feat/priv"]) },
  });
  expect(privRes).toMatchObject({ ok: true, output: { outcome: "blocked", allowable: true } });
  expect(JSON.stringify(env.store.frontGate.listBlockedItems({ status: "all", limit: 20 }))).not.toContain(FAKE_PRIVATE_WORD);

  git(env.aiRepo, ["tag", "v1"]);
  const tagRes = await env.service.pushCode(ROLE_CALLER, {
    projectId: PROJECT_ID, branch: "feat/priv",
    source: { kind: "bundle", bundleBase64: env.createBundleBase64(["refs/heads/feat/priv", "refs/tags/v1"]) },
  });
  expect(tagRes).toMatchObject({ ok: true, output: { outcome: "blocked", allowable: false } });
});

it("gates workflow edits on explicit owner board-device approval", async () => {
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
  if (!wfBlocked.ok || wfBlocked.output.outcome !== "blocked") throw new Error("expected workflow block");
  const { blockId, contentFingerprint: fp } = wfBlocked.output;
  expect(env.service.approveBlocked(OWNER_BOARD_CALLER, { blockId, expectedFingerprint: fp }).ok).toBe(true);
  expect(await env.service.pushCode(ROLE_CALLER, {
    projectId: PROJECT_ID, branch: "feat/wf", source: { kind: "bundle", bundleBase64: wfBundle },
  })).toMatchObject({ ok: true, output: { outcome: "pushed", approvedBlockId: blockId } });
  expect(existsSync(env.poisonSentinel)).toBe(false);
});
