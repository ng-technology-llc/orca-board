import { spawn } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { LeakScanResult } from "../index.ts";

export function buildFakeGitHubToken(): string {
  return ["ghp_", "A1b2C3d4E5f6", "G7h8I9j0K1l2", "M3n4O5p6Q7r8"].join("");
}

export function buildFakeStripeKey(): string {
  return ["sk", "_live_", "51MockKey99AaBbCcDdEeFfGgHh"].join("");
}

export function buildFakeBearerToken(): string {
  return ["mySuper", "SecretToken", "1234567890", "abcd"].join("");
}

export const FAKE_PRIV_ASCII = ["fake", "box", "99"].join("");

export function runTestGit(
  cwd: string,
  args: readonly string[],
): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }> {
  return new Promise((resolvePromise) => {
    const child = spawn("git", args, {
      cwd,
      env: {
        PATH: process.env["PATH"],
        HOME: cwd,
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_AUTHOR_NAME: "Test Bot",
        GIT_AUTHOR_EMAIL: "test@example.com",
        GIT_COMMITTER_NAME: "Test Bot",
        GIT_COMMITTER_EMAIL: "test@example.com",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (c: Buffer) => out.push(c));
    child.stderr.on("data", (c: Buffer) => err.push(c));
    child.on("close", (code) => {
      resolvePromise({
        code: code ?? 1,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    });
  });
}

async function initTempGitRepo(
  tempDir: string,
): Promise<{ readonly repoDir: string; readonly baseSha: string }> {
  const repoDir = join(tempDir, "repo");
  await mkdir(repoDir, { recursive: true });
  for (const args of [
    ["init", "-b", "main"],
    ["add", "README.md"],
    ["commit", "-m", "init"],
  ]) {
    if (args[0] === "add") {
      await writeFile(join(repoDir, "README.md"), "hello\n", "utf8");
    }
    const res = await runTestGit(repoDir, args);
    if (res.code !== 0) throw new Error(res.stderr);
  }
  const head = await runTestGit(repoDir, ["rev-parse", "HEAD"]);
  if (head.code !== 0) throw new Error(head.stderr);
  return { repoDir, baseSha: head.stdout.trim() };
}

async function commitRepoFile(
  repoDir: string,
  relPath: string,
  content: string | Buffer,
  message: string,
): Promise<string> {
  const full = join(repoDir, relPath);
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, content);
  const addRes = await runTestGit(repoDir, ["add", relPath]);
  if (addRes.code !== 0) throw new Error(addRes.stderr);
  const commitRes = await runTestGit(repoDir, ["commit", "-m", message]);
  if (commitRes.code !== 0) throw new Error(commitRes.stderr);
  const head = await runTestGit(repoDir, ["rev-parse", "HEAD"]);
  if (head.code !== 0) throw new Error(head.stderr);
  return head.stdout.trim();
}

export interface LeakScanTestFixture {
  readonly tempDir: string;
  readonly privateConfigPath: string;
  readonly chinesePrivateWord: string;
  readonly initRepoWithBase: () => Promise<{ readonly repoDir: string; readonly baseSha: string }>;
  readonly commitFile: (
    repoDir: string,
    relPath: string,
    content: string | Buffer,
    message: string,
  ) => Promise<string>;
  readonly cleanup: () => Promise<void>;
}

export async function createLeakScanTestFixture(
  chinesePrivateWord: string,
): Promise<LeakScanTestFixture> {
  const tempDir = await mkdtemp(join(tmpdir(), "orca-leak-adv-"));
  const privateConfigPath = join(tempDir, "fake-private.toml");
  await writeFile(
    privateConfigPath,
    [
      "[[rules]]",
      'id = "fake-private-host"',
      'description = "Fake private host"',
      `regex = '''(?i)\\b${FAKE_PRIV_ASCII}\\b'''`,
      "",
      "[[rules]]",
      'id = "fake-private-cn"',
      'description = "Fake private CJK codename"',
      `regex = '''${chinesePrivateWord}'''`,
      "",
    ].join("\n"),
    "utf8",
  );
  return {
    tempDir,
    privateConfigPath,
    chinesePrivateWord,
    initRepoWithBase: () => initTempGitRepo(tempDir),
    commitFile: commitRepoFile,
    cleanup: () => rm(tempDir, { recursive: true, force: true }),
  };
}

export function findLeakedPlaintext(
  result: LeakScanResult,
  secrets: readonly string[],
): string | null {
  const serialized = JSON.stringify(result);
  for (const secret of secrets) {
    if (serialized.includes(secret)) return secret;
  }
  return null;
}
