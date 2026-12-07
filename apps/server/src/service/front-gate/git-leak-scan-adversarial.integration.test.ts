import { mkdirSync, writeFileSync } from "node:fs";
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
  INT_OWNER_EMAIL,
  INT_PROJECT_ID,
  INT_ROLE_CALLER,
  INT_SYNTHETIC_SECRET,
  INT_SYNTHETIC_STRIPE,
  createNoopIntLogger,
  gitIn,
  initTempGitWorkspace,
} from "./git-bundle-gitleaks.integration-helper.ts";
import { createFiveCategoryLeakScanner } from "./leak-scanner.ts";
import { createOwnerQuoteMatcher } from "./owner-quote-matcher.ts";

const OWNER_QUOTE = "所有经前台发出的代码改动和提交说明都必须逐提交通过五类检查，绝不许拆行绕过";
const FIVE_CAT_PAYLOAD = [
  `token=${INT_SYNTHETIC_SECRET}`,
  `private=${INT_FAKE_PRIVATE_WORD}`,
  OWNER_QUOTE,
  `${INT_HOME_DIR}/proj on ${INT_HOSTNAME}`,
  `mail ${INT_OWNER_EMAIL}`,
].join("\n");

const cleanups: Array<() => void> = [];
afterEach(() => { while (cleanups.length > 0) cleanups.pop()?.(); });

function setupAdversarialEnv(opts?: { readonly originGitleaksToml?: string; readonly maxSingleFileBytes?: number }) {
  const ws = initTempGitWorkspace(opts?.originGitleaksToml !== undefined ? { originGitleaksToml: opts.originGitleaksToml } : undefined);
  const bundle = createSqliteStoreBundle({ dbFile: ":memory:", backupsDir: "" });
  cleanups.push(() => { bundle.store.close(); ws.removeRoot(); });
  bundle.frontGateStore.registerProjectRepo({
    projectId: INT_PROJECT_ID, githubRepo: GithubRepoSlugSchema.parse("acme/demo"),
    remoteUrl: ws.remoteBare, updatedAt: "2026-12-07T12:00:00.000Z",
  });
  const matcher = createOwnerQuoteMatcher();
  matcher.addOwnerMessage(OWNER_QUOTE);
  const service = createFrontGateService({
    store: bundle.frontGateStore,
    ownerQuoteMatcher: matcher,
    leakScanner: createFiveCategoryLeakScanner({
      gitleaksScanner: createGitleaksAdapter({ gitleaksBin: "gitleaks", privateConfigPath: ws.privateCfg }),
      ownerQuoteMatcher: matcher, homeDir: INT_HOME_DIR, hostnames: [INT_HOSTNAME], ownerEmails: [INT_OWNER_EMAIL],
    }),
    gitBareRepo: createGitBareRepoAdapter({ gitBin: "git", stateDir: ws.stateDir }),
    githubCli: { execute: () => Promise.resolve({ ok: true, data: null }) },
    researchLibrary: { execute: () => Promise.resolve({ ok: true, data: null }) },
    logger: createNoopIntLogger(), allowedGitAuthorEmail: INT_NOREPLY_EMAIL,
    ...(opts?.maxSingleFileBytes !== undefined ? { maxSingleFileBytes: opts.maxSingleFileBytes } : {}),
  });
  return { ...ws, frontGateStore: bundle.frontGateStore, service };
}

it("Review #1.1: catches all 5 categories inside small NUL-prefixed binary and UTF-16LE BOM files", async () => {
  const env = setupAdversarialEnv();
  gitIn(env.aiRepo, ["checkout", "-b", "feat/nul-small"]);
  writeFileSync(join(env.aiRepo, "nul.dat"), Buffer.concat([Buffer.from([0x00]), Buffer.from(FIVE_CAT_PAYLOAD, "utf8")]));
  gitIn(env.aiRepo, ["add", "nul.dat"]);
  gitIn(env.aiRepo, ["commit", "-m", "chore: add small nul file"]);
  const nulRes = await env.service.pushCode(INT_ROLE_CALLER, {
    projectId: INT_PROJECT_ID, branch: "feat/nul-small",
    source: { kind: "bundle", bundleBase64: env.createBundleBase64(["origin/main..refs/heads/feat/nul-small"]) },
  });
  if (!nulRes.ok || nulRes.output.outcome !== "blocked") throw new Error("expected nul file block");
  expect(nulRes.output.findings.map((f) => f.category)).toEqual(
    expect.arrayContaining(["secret", "private_word", "owner_quote", "home_path_or_hostname", "email"]),
  );

  gitIn(env.aiRepo, ["checkout", "main"]);
  gitIn(env.aiRepo, ["checkout", "-b", "feat/utf16"]);
  writeFileSync(join(env.aiRepo, "notes-utf16.txt"), Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(FIVE_CAT_PAYLOAD, "utf16le")]));
  gitIn(env.aiRepo, ["add", "notes-utf16.txt"]);
  gitIn(env.aiRepo, ["commit", "-m", "docs: add utf16 file"]);
  const u16Res = await env.service.pushCode(INT_ROLE_CALLER, {
    projectId: INT_PROJECT_ID, branch: "feat/utf16",
    source: { kind: "bundle", bundleBase64: env.createBundleBase64(["origin/main..refs/heads/feat/utf16"]) },
  });
  if (!u16Res.ok || u16Res.output.outcome !== "blocked") throw new Error("expected utf16 block");
  expect(u16Res.output.findings.map((f) => f.category)).toEqual(
    expect.arrayContaining(["secret", "private_word", "owner_quote", "home_path_or_hostname", "email"]),
  );
});

it("Review #1.2: catches all 5 categories hidden in filenames and rename paths with zero raw paths in SQLite", async () => {
  const env = setupAdversarialEnv();
  gitIn(env.aiRepo, ["checkout", "-b", "feat/paths"]);
  const badDir = join(env.aiRepo, `dir-${INT_HOSTNAME}`, OWNER_QUOTE);
  mkdirSync(badDir, { recursive: true });
  writeFileSync(join(badDir, `${INT_SYNTHETIC_SECRET}_${INT_FAKE_PRIVATE_WORD}_${INT_OWNER_EMAIL}.txt`), "ok\n");
  gitIn(env.aiRepo, ["add", "."]);
  gitIn(env.aiRepo, ["commit", "-m", "chore: clean body only"]);

  const pathRes = await env.service.pushCode(INT_ROLE_CALLER, {
    projectId: INT_PROJECT_ID, branch: "feat/paths",
    source: { kind: "bundle", bundleBase64: env.createBundleBase64(["origin/main..refs/heads/feat/paths"]) },
  });
  if (!pathRes.ok || pathRes.output.outcome !== "blocked") throw new Error("expected path leak block");
  expect(pathRes.output.findings.map((f) => f.category)).toEqual(
    expect.arrayContaining(["secret", "private_word", "owner_quote", "home_path_or_hostname", "email"]),
  );
  const serialized = JSON.stringify({
    blocked: env.frontGateStore.listBlockedItems({ status: "all", limit: 20 }),
    audit: env.frontGateStore.listAuditEntries(20),
  });
  expect(serialized).not.toContain(INT_SYNTHETIC_SECRET);
  expect(serialized).not.toContain(INT_FAKE_PRIVATE_WORD);
  expect(serialized).not.toContain(INT_HOSTNAME);
  expect(serialized).not.toContain(INT_OWNER_EMAIL);

  gitIn(env.aiRepo, ["checkout", "main"]);
  gitIn(env.aiRepo, ["checkout", "-b", "feat/rename-path"]);
  const oldBadName = `old_${INT_FAKE_PRIVATE_WORD}.txt`;
  writeFileSync(join(env.aiRepo, oldBadName), "rename-body-1234567890\n");
  gitIn(env.aiRepo, ["add", oldBadName]);
  gitIn(env.aiRepo, ["commit", "-m", "wip: temp name"]);
  gitIn(env.aiRepo, ["mv", oldBadName, "clean-final.txt"]);
  gitIn(env.aiRepo, ["commit", "-m", "chore: rename to clean"]);
  const renRes = await env.service.pushCode(INT_ROLE_CALLER, {
    projectId: INT_PROJECT_ID, branch: "feat/rename-path",
    source: { kind: "bundle", bundleBase64: env.createBundleBase64(["origin/main..refs/heads/feat/rename-path"]) },
  });
  expect(renRes).toMatchObject({ ok: true, output: { outcome: "blocked" } });
});

it("Review #2.1: catches 5-line curl auth header, punctuation/CJK-adjacent secrets, and underscore private word", async () => {
  const env = setupAdversarialEnv();
  const bearerVal = ["AbCdEf1234", "567890GhIj", "KlMnOpQrSt", "UvWxYz"].join("");
  const authHeader = ["  -H 'Auth", "orization: Bea", "rer ", bearerVal, "' \\"].join("");
  const multiLineCurl = [
    ["cu", "rl \\"].join(""),
    "  -X POST \\",
    "  -H 'Accept: application/json' \\",
    authHeader,
    "  https://api.example.com/v1/items",
  ].join("\n");

  expect(await env.service.githubProxy(INT_ROLE_CALLER, {
    projectId: INT_PROJECT_ID, operation: { action: "issue_comment", issueNumber: 96, body: multiLineCurl },
  })).toMatchObject({ ok: true, output: { outcome: "blocked", allowable: false } });

  gitIn(env.aiRepo, ["checkout", "-b", "feat/curl-msg"]);
  writeFileSync(join(env.aiRepo, "clean.txt"), "ok\n");
  gitIn(env.aiRepo, ["add", "clean.txt"]);
  gitIn(env.aiRepo, ["commit", "-m", `docs: example\n\n${multiLineCurl}`]);
  expect(await env.service.pushCode(INT_ROLE_CALLER, {
    projectId: INT_PROJECT_ID, branch: "feat/curl-msg",
    source: { kind: "bundle", bundleBase64: env.createBundleBase64(["origin/main..refs/heads/feat/curl-msg"]) },
  })).toMatchObject({ ok: true, output: { outcome: "blocked", allowable: false } });

  expect(await env.service.githubProxy(INT_ROLE_CALLER, {
    projectId: INT_PROJECT_ID, operation: { action: "issue_comment", issueNumber: 96, body: `key is ${INT_SYNTHETIC_STRIPE}.` },
  })).toMatchObject({ ok: true, output: { outcome: "blocked", allowable: false } });
  expect(await env.service.githubProxy(INT_ROLE_CALLER, {
    projectId: INT_PROJECT_ID, operation: { action: "issue_comment", issueNumber: 96, body: `密钥是${INT_SYNTHETIC_STRIPE}请核对` },
  })).toMatchObject({ ok: true, output: { outcome: "blocked", allowable: false } });
  expect(await env.service.githubProxy(INT_ROLE_CALLER, {
    projectId: INT_PROJECT_ID, operation: { action: "issue_comment", issueNumber: 96, body: `host_${INT_FAKE_PRIVATE_WORD}_prod` },
  })).toMatchObject({ ok: true, output: { outcome: "blocked", allowable: true } });
});

it("Review #2.1 & #1.3: applies trusted origin .gitleaks.toml custom rules and blocks oversized text bombs", async () => {
  const customRuleToken = ["ORCA", "CUSTOM", "RULE", "998877"].join("-");
  const customToml = `[extend]\nuseDefault = true\n[[rules]]\nid = "repo-custom-token"\nregex = '''${customRuleToken}'''\n`;
  const env = setupAdversarialEnv({ originGitleaksToml: customToml, maxSingleFileBytes: 64 * 1024 });

  gitIn(env.aiRepo, ["checkout", "-b", "feat/custom-rule"]);
  writeFileSync(join(env.aiRepo, "cfg.txt"), `val=${customRuleToken}\n`);
  gitIn(env.aiRepo, ["add", "cfg.txt"]);
  gitIn(env.aiRepo, ["commit", "-m", "chore: test custom rule"]);
  expect(await env.service.pushCode(INT_ROLE_CALLER, {
    projectId: INT_PROJECT_ID, branch: "feat/custom-rule",
    source: { kind: "bundle", bundleBase64: env.createBundleBase64(["origin/main..refs/heads/feat/custom-rule"]) },
  })).toMatchObject({ ok: true, output: { outcome: "blocked", allowable: false } });

  gitIn(env.aiRepo, ["checkout", "main"]);
  gitIn(env.aiRepo, ["checkout", "-b", "feat/text-bomb"]);
  writeFileSync(join(env.aiRepo, "bomb.txt"), "A".repeat(128 * 1024));
  gitIn(env.aiRepo, ["add", "bomb.txt"]);
  gitIn(env.aiRepo, ["commit", "-m", "chore: big text"]);
  expect(await env.service.pushCode(INT_ROLE_CALLER, {
    projectId: INT_PROJECT_ID, branch: "feat/text-bomb",
    source: { kind: "bundle", bundleBase64: env.createBundleBase64(["origin/main..refs/heads/feat/text-bomb"]) },
  })).toMatchObject({ ok: true, output: { outcome: "blocked", allowable: false } });
});
