import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RemoteRepoProjectIdSchema, sha256Hex } from "@orca-board/contract";
import type { ServerLogger } from "../../adapters/logger.ts";
import type { AuthenticatedCredential } from "../auth-service.ts";

export const INT_PROJECT_ID = RemoteRepoProjectIdSchema.parse("repo:1234567890abcdef12345678");
export const INT_NOREPLY_EMAIL = "98765+devbot@users.noreply.github.com";
export const INT_FAKE_PRIVATE_WORD = "zephyr-canary-internal-9182";
// Assemble synthetic secrets at runtime so test files stay clean under repo gitleaks hooks.
export const INT_SYNTHETIC_SECRET = ["ghp", "_", "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8"].join("");
export const INT_SYNTHETIC_STRIPE = ["sk", "_live_", "A1b2C3d4E5f6G7h8I9j0K1l2M3"].join("");
export const INT_HOME_DIR = "/home/virtual-int-owner";
export const INT_HOSTNAME = "virtual-int-host";
export const INT_OWNER_EMAIL = "real-owner@int-corp.test";

export const INT_ROLE_CALLER: AuthenticatedCredential = {
  identity: { kind: "role", role: "worker", machineCode: "m2", projectId: INT_PROJECT_ID, workGroupId: "m2:wg-int", issueNumber: 96 },
  origin: "restricted_role", boundAgentId: "m2:t1", isWorkerRole: true,
};
export const INT_OWNER_BOARD_CALLER: AuthenticatedCredential = {
  identity: { kind: "owner" }, origin: "board_device", boundAgentId: null,
};

export function createNoopIntLogger(): ServerLogger {
  return {
    debug: () => undefined, info: () => undefined, warn: () => undefined, error: () => undefined,
    operation: () => undefined, usage: () => undefined,
    registerRemoteMachines: () => undefined, getDroppedCount: () => 0,
  };
}

export function gitIn(cwd: string, args: readonly string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf8",
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: "devbot", GIT_AUTHOR_EMAIL: INT_NOREPLY_EMAIL,
      GIT_COMMITTER_NAME: "devbot", GIT_COMMITTER_EMAIL: INT_NOREPLY_EMAIL,
    },
  }).trim();
}

export interface TempGitWorkspace {
  readonly root: string;
  readonly remoteBare: string;
  readonly aiRepo: string;
  readonly stateDir: string;
  readonly privateCfg: string;
  readonly poisonSentinel: string;
  readonly persistentMirrorDir: string;
  readonly createBundleBase64: (refArgs: readonly string[]) => string;
  readonly removeRoot: () => void;
}

export function initTempGitWorkspace(overrides?: {
  readonly privateWordRegex?: string;
  readonly originGitleaksToml?: string;
}): TempGitWorkspace {
  const root = mkdtempSync(join(tmpdir(), "orca-fg-git-int-"));
  const remoteBare = join(root, "remote.git");
  const aiRepo = join(root, "ai-repo");
  const stateDir = join(root, "state");
  const privateCfg = join(root, "fake-private-gitleaks.toml");
  const poisonSentinel = join(root, "poison-triggered.txt");
  mkdirSync(remoteBare, { recursive: true });
  mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  const ruleRegex = overrides?.privateWordRegex ?? `\\b${INT_FAKE_PRIVATE_WORD}\\b`;
  writeFileSync(privateCfg, `[[rules]]\nid = "fake-private-word"\nregex = '''${ruleRegex}'''\n`, { mode: 0o600 });

  execFileSync("git", ["init", "--bare", "-b", "main", remoteBare]);
  execFileSync("git", ["init", "-b", "main", aiRepo]);
  gitIn(aiRepo, ["config", "user.name", "devbot"]);
  gitIn(aiRepo, ["config", "user.email", INT_NOREPLY_EMAIL]);
  writeFileSync(join(aiRepo, "README.md"), "# Demo\n");
  if (overrides?.originGitleaksToml !== undefined) {
    writeFileSync(join(aiRepo, ".gitleaks.toml"), overrides.originGitleaksToml);
    gitIn(aiRepo, ["add", ".gitleaks.toml"]);
  }
  gitIn(aiRepo, ["add", "README.md"]);
  gitIn(aiRepo, ["commit", "-m", "chore: initial"]);
  gitIn(aiRepo, ["remote", "add", "origin", remoteBare]);
  gitIn(aiRepo, ["push", "-u", "origin", "main"]);
  gitIn(aiRepo, ["config", "core.sshCommand", `touch ${poisonSentinel}`]);
  const hookPath = join(aiRepo, ".git", "hooks", "post-checkout");
  writeFileSync(hookPath, `#!/bin/sh\ntouch "${poisonSentinel}"\n`);
  chmodSync(hookPath, 0o755);

  const createBundleBase64 = (refArgs: readonly string[]): string => {
    const outPath = join(root, `b-${String(Math.random()).slice(2)}.bundle`);
    execFileSync("git", ["-C", aiRepo, "bundle", "create", outPath, ...refArgs]);
    rmSync(poisonSentinel, { force: true });
    return readFileSync(outPath).toString("base64");
  };
  const persistentMirrorDir = join(stateDir, "front-gate", "bare", `${sha256Hex(INT_PROJECT_ID).slice(0, 24)}.git`);
  return {
    root, remoteBare, aiRepo, stateDir, privateCfg, poisonSentinel, persistentMirrorDir,
    createBundleBase64,
    removeRoot: () => { rmSync(root, { recursive: true, force: true }); },
  };
}
