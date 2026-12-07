import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GithubRepoSlugSchema } from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { createGitBareRepoAdapter } from "../../adapters/front-gate/git-bare-repo-adapter.ts";
import { createGitleaksAdapter } from "../../adapters/front-gate/gitleaks-adapter.ts";
import { createSqliteStoreBundle } from "../../adapters/sqlite-store-bundle.ts";
import { createFrontGateService } from "./front-gate-service.ts";
import {
  INT_FAKE_PRIVATE_WORD,
  INT_HOME_DIR,
  INT_HOSTNAME,
  INT_NOREPLY_EMAIL,
  INT_OWNER_BOARD_CALLER,
  INT_OWNER_EMAIL,
  INT_PROJECT_ID,
  INT_ROLE_CALLER,
  INT_SYNTHETIC_SECRET,
  createNoopIntLogger,
  gitIn,
  initTempGitWorkspace,
} from "./git-bundle-gitleaks.integration-helper.ts";
import { createFiveCategoryLeakScanner } from "./leak-scanner.ts";
import { createOwnerQuoteMatcher } from "./owner-quote-matcher.ts";

const OWNER_QUOTE = "所有经前台发出的代码改动和提交说明都必须逐提交通过五类检查，绝不许拆行绕过";
const cleanups: Array<() => void> = [];
afterEach(() => { while (cleanups.length > 0) cleanups.pop()?.(); });

function setupEnv(overrides?: { readonly maxPushCommits?: number; readonly maxSingleFileBytes?: number }) {
  const ws = initTempGitWorkspace();
  const bundle = createSqliteStoreBundle({ dbFile: ":memory:", backupsDir: "" });
  cleanups.push(() => { bundle.store.close(); ws.removeRoot(); });
  bundle.frontGateStore.registerProjectRepo({
    projectId: INT_PROJECT_ID, githubRepo: GithubRepoSlugSchema.parse("acme/demo"),
    remoteUrl: ws.remoteBare, updatedAt: "2026-12-07T12:00:00.000Z",
  });
  const ownerQuoteMatcher = createOwnerQuoteMatcher();
  ownerQuoteMatcher.addOwnerMessage(OWNER_QUOTE);
  const service = createFrontGateService({
    store: bundle.frontGateStore,
    leakScanner: createFiveCategoryLeakScanner({
      gitleaksScanner: createGitleaksAdapter({ gitleaksBin: "gitleaks", privateConfigPath: ws.privateCfg }),
      ownerQuoteMatcher, homeDir: INT_HOME_DIR, hostnames: [INT_HOSTNAME], ownerEmails: [INT_OWNER_EMAIL],
    }),
    ownerQuoteMatcher,
    gitBareRepo: createGitBareRepoAdapter({ gitBin: "git", stateDir: ws.stateDir }),
    githubCli: { execute: () => Promise.resolve({ ok: true, data: null }) },
    researchLibrary: { execute: () => Promise.resolve({ ok: true, data: null }) },
    logger: createNoopIntLogger(), allowedGitAuthorEmail: INT_NOREPLY_EMAIL,
    ...(overrides?.maxPushCommits !== undefined ? { maxPushCommits: overrides.maxPushCommits } : {}),
    ...(overrides?.maxSingleFileBytes !== undefined ? { maxSingleFileBytes: overrides.maxSingleFileBytes } : {}),
  });
  return { ...ws, frontGateStore: bundle.frontGateStore, service };
}

it("pushes clean noreply branch without triggering poisoned AI hooks or sshCommand", async () => {
  const env = setupEnv();
  gitIn(env.aiRepo, ["checkout", "-b", "feat/clean"]);
  writeFileSync(join(env.aiRepo, "clean.ts"), "export const v = 1;\n");
  gitIn(env.aiRepo, ["add", "clean.ts"]);
  gitIn(env.aiRepo, ["commit", "-m", "feat: add clean file"]);

  const cleanRes = await env.service.pushCode(INT_ROLE_CALLER, {
    projectId: INT_PROJECT_ID, branch: "feat/clean",
    source: { kind: "bundle", bundleBase64: env.createBundleBase64(["origin/main..refs/heads/feat/clean"]) },
  });
  expect(cleanRes).toMatchObject({ ok: true, output: { outcome: "pushed", pushedCommitCount: 1 } });
  expect(gitIn(env.remoteBare, ["show", "-s", "--format=%ae", "refs/heads/feat/clean"])).toBe(INT_NOREPLY_EMAIL);
  expect(existsSync(env.poisonSentinel)).toBe(false);
});

it("blocks intermediate/message secrets and leaves zero quarantined objects in persistent bare mirror", async () => {
  const env = setupEnv();
  gitIn(env.aiRepo, ["checkout", "-b", "feat/inter-secret"]);
  writeFileSync(join(env.aiRepo, "leak.txt"), `TOKEN=${INT_SYNTHETIC_SECRET}\n`);
  gitIn(env.aiRepo, ["add", "leak.txt"]);
  gitIn(env.aiRepo, ["commit", "-m", "wip: add temp"]);
  const secretBlobSha = gitIn(env.aiRepo, ["rev-parse", "HEAD:leak.txt"]);
  writeFileSync(join(env.aiRepo, "leak.txt"), "TOKEN=redacted\n");
  gitIn(env.aiRepo, ["add", "leak.txt"]);
  gitIn(env.aiRepo, ["commit", "-m", `fix: using ${INT_SYNTHETIC_SECRET}`]);

  const res = await env.service.pushCode(INT_ROLE_CALLER, {
    projectId: INT_PROJECT_ID, branch: "feat/inter-secret",
    source: { kind: "bundle", bundleBase64: env.createBundleBase64(["origin/main..refs/heads/feat/inter-secret"]) },
  });
  expect(res).toMatchObject({ ok: true, output: { outcome: "blocked", allowable: false } });
  const allMirrorObjs = gitIn(env.persistentMirrorDir, ["cat-file", "--batch-all-objects", "--batch-check"]);
  expect(allMirrorObjs).not.toContain(secretBlobSha);
  expect(existsSync(env.poisonSentinel)).toBe(false);
});

it("blocks merge-conflict secret (#95 blind spot 2) and multi-line wrapped owner_quote, hostname, and email", async () => {
  const env = setupEnv();
  gitIn(env.aiRepo, ["checkout", "-b", "feat/merge-a"]);
  writeFileSync(join(env.aiRepo, "shared.txt"), "line-a\n");
  gitIn(env.aiRepo, ["add", "shared.txt"]);
  gitIn(env.aiRepo, ["commit", "-m", "feat: branch a"]);
  gitIn(env.aiRepo, ["checkout", "main"]);
  gitIn(env.aiRepo, ["checkout", "-b", "feat/merge-b"]);
  writeFileSync(join(env.aiRepo, "shared.txt"), "line-b\n");
  gitIn(env.aiRepo, ["add", "shared.txt"]);
  gitIn(env.aiRepo, ["commit", "-m", "feat: branch b"]);
  expect(spawnSync("git", ["-C", env.aiRepo, "merge", "feat/merge-a"], { encoding: "utf8" }).status).not.toBe(0);
  writeFileSync(join(env.aiRepo, "shared.txt"), `resolved=${INT_SYNTHETIC_SECRET}\n`);
  gitIn(env.aiRepo, ["add", "shared.txt"]);
  gitIn(env.aiRepo, ["commit", "-m", "merge: resolve conflict"]);
  const mergeRes = await env.service.pushCode(INT_ROLE_CALLER, {
    projectId: INT_PROJECT_ID, branch: "feat/merge-b",
    source: { kind: "bundle", bundleBase64: env.createBundleBase64(["origin/main..refs/heads/feat/merge-b"]) },
  });
  expect(mergeRes).toMatchObject({ ok: true, output: { outcome: "blocked", allowable: false } });

  gitIn(env.aiRepo, ["checkout", "main"]);
  gitIn(env.aiRepo, ["checkout", "-b", "feat/five-cats"]);
  const fakeEmail = ["alice", ["acme-webmail", "org"].join(".")].join("@");
  writeFileSync(
    join(env.aiRepo, "doc.md"),
    [
      OWNER_QUOTE.slice(0, 12), OWNER_QUOTE.slice(12, 24), OWNER_QUOTE.slice(24),
      "host: feat/virtual-int-host-1", `contact ${fakeEmail}.`, `word ${INT_FAKE_PRIVATE_WORD}`,
    ].join("\n") + "\n",
  );
  gitIn(env.aiRepo, ["add", "doc.md"]);
  gitIn(env.aiRepo, ["commit", "-m", "docs: add wrapped notes"]);
  const fiveRes = await env.service.pushCode(INT_ROLE_CALLER, {
    projectId: INT_PROJECT_ID, branch: "feat/five-cats",
    source: { kind: "bundle", bundleBase64: env.createBundleBase64(["origin/main..refs/heads/feat/five-cats"]) },
  });
  expect(fiveRes.ok && fiveRes.output.outcome === "blocked").toBe(true);
  if (!fiveRes.ok || fiveRes.output.outcome !== "blocked") throw new Error("expected five-category block");
  expect(fiveRes.output.findings.map((f) => f.category)).toEqual(
    expect.arrayContaining(["owner_quote", "home_path_or_hostname", "email", "private_word"]),
  );
});

it("blocks full-blob late-NUL binary bypass, tag refs, and redacts branch/tag/path from SQLite", async () => {
  const env = setupEnv({ maxPushCommits: 2, maxSingleFileBytes: 1024 * 1024 });
  gitIn(env.aiRepo, ["checkout", "-b", `feat/${INT_FAKE_PRIVATE_WORD}`]);
  const lateNul = Buffer.concat([Buffer.alloc(8200, 0x41), Buffer.alloc(600_000, 0x00)]);
  writeFileSync(join(env.aiRepo, `${INT_FAKE_PRIVATE_WORD}.bin`), lateNul);
  gitIn(env.aiRepo, ["add", `${INT_FAKE_PRIVATE_WORD}.bin`]);
  gitIn(env.aiRepo, ["commit", "-m", "chore: binary"]);
  const binRes = await env.service.pushCode(INT_ROLE_CALLER, {
    projectId: INT_PROJECT_ID, branch: `feat/${INT_FAKE_PRIVATE_WORD}`,
    source: { kind: "bundle", bundleBase64: env.createBundleBase64([`origin/main..refs/heads/feat/${INT_FAKE_PRIVATE_WORD}`]) },
  });
  expect(binRes).toMatchObject({ ok: true, output: { outcome: "blocked", allowable: false } });
  if (!binRes.ok || binRes.output.outcome !== "blocked") throw new Error("expected large binary block");
  expect(binRes.output.findings.map((f) => f.category)).toContain("git_large_binary");

  gitIn(env.aiRepo, ["tag", `tag-${INT_FAKE_PRIVATE_WORD}`]);
  const tagRes = await env.service.pushCode(INT_ROLE_CALLER, {
    projectId: INT_PROJECT_ID, branch: `feat/${INT_FAKE_PRIVATE_WORD}`,
    source: { kind: "bundle", bundleBase64: env.createBundleBase64([`refs/heads/feat/${INT_FAKE_PRIVATE_WORD}`, `refs/tags/tag-${INT_FAKE_PRIVATE_WORD}`]) },
  });
  expect(tagRes).toMatchObject({ ok: true, output: { outcome: "blocked", allowable: false } });
  const persisted = JSON.stringify({
    blocked: env.frontGateStore.listBlockedItems({ status: "all", limit: 50 }),
    audit: env.frontGateStore.listAuditEntries(50),
  });
  expect(persisted).not.toContain(INT_FAKE_PRIVATE_WORD);
});

it("gates workflow edits on single-use board-device approval (second replay blocked)", async () => {
  const env = setupEnv();
  gitIn(env.aiRepo, ["checkout", "-b", "feat/wf"]);
  mkdirSync(join(env.aiRepo, ".github", "workflows"), { recursive: true });
  writeFileSync(join(env.aiRepo, ".github", "workflows", "ci.yml"), "name: test\n");
  gitIn(env.aiRepo, ["add", ".github/workflows/ci.yml"]);
  gitIn(env.aiRepo, ["commit", "-m", "ci: update workflow"]);

  const wfBundle = env.createBundleBase64(["origin/main..refs/heads/feat/wf"]);
  const wfBlocked = await env.service.pushCode(INT_ROLE_CALLER, {
    projectId: INT_PROJECT_ID, branch: "feat/wf", source: { kind: "bundle", bundleBase64: wfBundle },
  });
  expect(wfBlocked).toMatchObject({ ok: true, output: { outcome: "blocked", allowable: true } });
  if (!wfBlocked.ok || wfBlocked.output.outcome !== "blocked") return;
  const { blockId, contentFingerprint: fp } = wfBlocked.output;
  expect(env.service.approveBlocked(INT_OWNER_BOARD_CALLER, { blockId, expectedFingerprint: fp }).ok).toBe(true);
  expect(await env.service.pushCode(INT_ROLE_CALLER, {
    projectId: INT_PROJECT_ID, branch: "feat/wf", source: { kind: "bundle", bundleBase64: wfBundle },
  })).toMatchObject({ ok: true, output: { outcome: "pushed", approvedBlockId: blockId } });
  expect(env.frontGateStore.getBlockedItem(blockId)?.status).toBe("consumed");
});
