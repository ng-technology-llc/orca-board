import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { LOCAL_MACHINE_CODE } from "@orca-board/contract";
import { expect, it } from "vitest";
import { writeFakeHc } from "../agent-slash-commands-fakes-test-fixture.ts";
import { listGitRepoFiles, resolveGitRepoRoot, type ListGitRepoFilesResult } from "./git-repo-files-adapter.ts";
import { createHerdrClient } from "./herdr-client.ts";
import type { HerdrClientPort } from "./herdr-types.ts";
import { createNoopLogger } from "./logger.ts";

const GIT_ENV = {
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "orca-test",
  GIT_COMMITTER_NAME: "orca-test",
  GIT_AUTHOR_EMAIL: "",
  GIT_COMMITTER_EMAIL: "",
};

function runGit(cwd: string, args: readonly string[]): string {
  return execFileSync("git", args, {
    cwd,
    env: { ...process.env, ...GIT_ENV },
    encoding: "utf8",
  }).trim();
}

function writeFile(root: string, rel: string, body = "x\n"): void {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, body, "utf8");
}

function buildRepoWithDeletedAndSubmodule(sandboxRoot: string): string {
  const subRepo = join(sandboxRoot, "sub-origin");
  mkdirSync(subRepo, { recursive: true });
  runGit(subRepo, ["init", "-q"]);
  writeFile(subRepo, "sub-file.txt", "sub\n");
  runGit(subRepo, ["add", "-A"]);
  runGit(subRepo, ["commit", "-q", "-m", "sub init"]);
  const subHead = runGit(subRepo, ["rev-parse", "HEAD"]);

  const mainRepo = join(sandboxRoot, "main-repo");
  mkdirSync(mainRepo, { recursive: true });
  runGit(mainRepo, ["init", "-q"]);
  writeFile(mainRepo, ".gitignore", "*.log\n");
  writeFile(mainRepo, "keep.txt");
  writeFile(mainRepo, "src/app.ts");
  writeFile(mainRepo, "deleted-after-commit.txt");
  runGit(mainRepo, ["add", "-A"]);
  runGit(mainRepo, ["update-index", "--add", "--cacheinfo", `160000,${subHead},vendor/sub`]);
  runGit(mainRepo, ["commit", "-q", "-m", "initial commit with submodule"]);

  writeFile(mainRepo, "vendor/sub/inside.txt", "inside\n");
  unlinkSync(join(mainRepo, "deleted-after-commit.txt"));
  writeFile(mainRepo, "fresh.md");
  writeFile(mainRepo, "ignored.log");
  return mainRepo;
}

function createFakeBox2Client(sandboxRoot: string): HerdrClientPort {
  const hcBin = join(sandboxRoot, "fake-hc");
  writeFakeHc(hcBin, {
    coreName: "local-core",
    terminals: [],
    machines: [
      {
        name: "box2",
        target: "ssh",
        id: "box2-core-id",
        host: "box2.invalid",
        session: "box2",
        version: "0.1.23",
        state: "connected",
      },
    ],
    execLog: join(sandboxRoot, "exec.jsonl"),
  });
  return createHerdrClient({
    bin: hcBin,
    reconnectInitialMs: 50,
    reconnectMaxMs: 200,
    heartbeatTimeoutMs: 5_000,
    logger: createNoopLogger(),
  });
}

function sortedOkPaths(result: ListGitRepoFilesResult): readonly string[] {
  expect(result.ok).toBe(true);
  return result.ok ? [...result.paths].sort() : [];
}

it("excludes disk-deleted tracked files and gitlink submodules consistently on local and remote machines", async () => {
  const sandboxRoot = realpathSync(mkdtempSync(join(tmpdir(), "orca-514-git-int-")));
  const logger = createNoopLogger();
  const herdrClient = createFakeBox2Client(sandboxRoot);
  try {
    const repoRoot = buildRepoWithDeletedAndSubmodule(sandboxRoot);
    const expected = [".gitignore", "fresh.md", "keep.txt", "src/app.ts"].sort();

    const localTarget = { herdrClient, machineName: null, machineCode: LOCAL_MACHINE_CODE, cwd: repoRoot, timeoutSeconds: 5, logger };
    const remoteTarget = { herdrClient, machineName: "box2", machineCode: "m2", cwd: repoRoot, timeoutSeconds: 5, logger };

    expect(await resolveGitRepoRoot({ ...localTarget, cwd: join(repoRoot, "src") })).toEqual({ ok: true, root: repoRoot });
    expect(await resolveGitRepoRoot({ ...remoteTarget, cwd: join(repoRoot, "src") })).toEqual({ ok: true, root: repoRoot });

    const localPaths = sortedOkPaths(await listGitRepoFiles(localTarget));
    const remotePaths = sortedOkPaths(await listGitRepoFiles(remoteTarget));
    expect(localPaths).toEqual(expected);
    expect(remotePaths).toEqual(expected);
  } finally {
    await herdrClient.close();
    rmSync(sandboxRoot, { recursive: true, force: true });
  }
});

it("reports terminal_cwd_unavailable on both local and remote machines when working directory does not exist", async () => {
  const sandboxRoot = realpathSync(mkdtempSync(join(tmpdir(), "orca-514-git-cwd-")));
  const logger = createNoopLogger();
  const herdrClient = createFakeBox2Client(sandboxRoot);
  try {
    const missingDir = join(sandboxRoot, "does-not-exist");
    expect(
      await resolveGitRepoRoot({
        herdrClient,
        machineName: null,
        machineCode: LOCAL_MACHINE_CODE,
        cwd: missingDir,
        timeoutSeconds: 5,
        logger,
      }),
    ).toEqual({ ok: false, code: "AGENT_FILES_UNAVAILABLE", reason: "terminal_cwd_unavailable" });

    expect(
      await resolveGitRepoRoot({
        herdrClient,
        machineName: "box2",
        machineCode: "m2",
        cwd: missingDir,
        timeoutSeconds: 5,
        logger,
      }),
    ).toEqual({ ok: false, code: "AGENT_FILES_UNAVAILABLE", reason: "terminal_cwd_unavailable" });
  } finally {
    await herdrClient.close();
    rmSync(sandboxRoot, { recursive: true, force: true });
  }
});
