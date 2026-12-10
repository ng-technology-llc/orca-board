import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_MACHINE_CODE } from "@orca-board/contract";
import { afterEach, expect, it } from "vitest";
import { createNoopLogger } from "./logger.ts";
import { MAX_REPO_RESOLUTION_HOPS } from "./project-resolver-git.ts";
import { createProjectResolver } from "./project-resolver.ts";

const tempDirs: string[] = [];

const GIT_IDENTITY = {
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};

function cleanGitEnv(): NodeJS.ProcessEnv {
  return {
    ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_"))),
    ...GIT_IDENTITY,
  };
}

function git(cwd: string, args: readonly string[]): void {
  execFileSync("git", args, {
    cwd,
    env: cleanGitEnv(),
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function makeScratchRoot(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "orca-repo-chain-")));
  tempDirs.push(dir);
  return dir;
}

function makeGitRepo(dir: string, origin?: string, withCommit = false): string {
  mkdirSync(dir, { recursive: true });
  git(dir, ["init", "-q"]);
  if (withCommit) {
    git(dir, ["commit", "-q", "--allow-empty", "-m", "init"]);
  }
  if (origin !== undefined) {
    git(dir, ["remote", "add", "origin", origin]);
  }
  return dir;
}

function createLocalResolver() {
  return createProjectResolver({
    herdrClient: {
      start: () => Promise.resolve(),
      listTerminals: () => Promise.resolve({ terminals: [], hidden_finished: 0, machines: [] }),
      listMachines: () => Promise.resolve([]),
      execOnMachine: () => Promise.reject(new Error("unexpected remote exec")),
      isConnected: () => true,
      close: () => Promise.resolve(),
    },
    cacheTtlMs: 60_000,
    remoteExecTimeoutSeconds: 5,
    logger: createNoopLogger(),
  });
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

it("breaks cleanly on a real git self-cycle (origin points to itself)", async () => {
  const root = makeScratchRoot();
  const resolver = createLocalResolver();
  const selfRepo = makeGitRepo(join(root, "self-loop"));
  git(selfRepo, ["remote", "add", "origin", selfRepo]);

  const selfProject = await resolver.resolveProject({
    machineCode: LOCAL_MACHINE_CODE,
    hcMachineName: null,
    cwd: selfRepo,
    machineConnected: true,
  });
  expect(selfProject.kind).toBe("local");
  expect(selfProject.name).toBe("self-loop");
});

it("breaks cleanly on a real git 2-repo local origin cycle (A <-> B)", async () => {
  const root = makeScratchRoot();
  const resolver = createLocalResolver();
  const repoA = makeGitRepo(join(root, "cycle-a"));
  const repoB = makeGitRepo(join(root, "cycle-b"), repoA);
  git(repoA, ["remote", "add", "origin", repoB]);

  const fromA = await resolver.resolveProject({
    machineCode: LOCAL_MACHINE_CODE,
    hcMachineName: null,
    cwd: repoA,
    machineConnected: true,
  });
  expect(fromA.kind).toBe("local");
  expect(fromA.name).toBe("cycle-a");
});

it("breaks cleanly when an outer repo's origin points to its nested repo", async () => {
  const root = makeScratchRoot();
  const resolver = createLocalResolver();
  const outer = makeGitRepo(join(root, "outer-cycle"));
  const nested = makeGitRepo(join(outer, "tools", "nested-cycle"));
  git(outer, ["remote", "add", "origin", nested]);

  const fromNested = await resolver.resolveProject({
    machineCode: LOCAL_MACHINE_CODE,
    hcMachineName: null,
    cwd: nested,
    machineConnected: true,
  });
  expect(fromNested.kind).toBe("local");
  expect(fromNested.name).toBe("nested-cycle");
});

it("caps overly long local origin chains at MAX_REPO_RESOLUTION_HOPS", async () => {
  const root = makeScratchRoot();
  const resolver = createLocalResolver();
  const chainLength = MAX_REPO_RESOLUTION_HOPS + 2;
  const repos: string[] = [];

  for (let i = 0; i <= chainLength; i += 1) {
    const dir = join(root, `chain-${String(i)}`);
    const upstream = i > 0 ? repos[i - 1] : undefined;
    repos.push(makeGitRepo(dir, upstream));
  }

  const leaf = repos[chainLength];
  if (leaf === undefined) throw new Error("missing leaf repo");
  const resolved = await resolver.resolveProject({
    machineCode: LOCAL_MACHINE_CODE,
    hcMachineName: null,
    cwd: leaf,
    machineConnected: true,
  });
  expect(resolved.kind).toBe("local");
  expect(resolved.name).toBe(`chain-${String(chainLength - MAX_REPO_RESOLUTION_HOPS)}`);
});

it("names a remote-less repo after the root main folder when first opened from a path or file:// clone", async () => {
  const root = makeScratchRoot();
  const resolver = createLocalResolver();

  const mainLocal = makeGitRepo(join(root, "primary-local-repo"), undefined, true);
  const pathClone = join(root, "cloned-name-only");
  git(root, ["clone", "-q", mainLocal, pathClone]);
  const fileClone = join(root, "file-cloned-name");
  git(root, ["clone", "-q", `file://${mainLocal}`, fileClone]);

  const fromPathClone = await resolver.resolveProject({
    machineCode: LOCAL_MACHINE_CODE,
    hcMachineName: null,
    cwd: pathClone,
    machineConnected: true,
  });
  const fromFileClone = await resolver.resolveProject({
    machineCode: LOCAL_MACHINE_CODE,
    hcMachineName: null,
    cwd: fileClone,
    machineConnected: true,
  });

  expect(fromPathClone.kind).toBe("local");
  expect(fromPathClone.name).toBe("primary-local-repo");
  expect(fromFileClone).toEqual(fromPathClone);
});

it("resolves a relative local origin path against the repo main directory", async () => {
  const root = makeScratchRoot();
  const resolver = createLocalResolver();

  const mainLocal = makeGitRepo(join(root, "primary-local-repo"));
  const relClone = makeGitRepo(join(root, "relative-origin-repo"), "../primary-local-repo");

  const fromMain = await resolver.resolveProject({
    machineCode: LOCAL_MACHINE_CODE,
    hcMachineName: null,
    cwd: mainLocal,
    machineConnected: true,
  });
  const fromRelClone = await resolver.resolveProject({
    machineCode: LOCAL_MACHINE_CODE,
    hcMachineName: null,
    cwd: relClone,
    machineConnected: true,
  });

  expect(fromRelClone.kind).toBe("local");
  expect(fromRelClone.name).toBe("primary-local-repo");
  expect(fromRelClone).toEqual(fromMain);
});

it("does not merge into an outer repo when origin points to a plain empty subfolder inside that outer repo", async () => {
  const root = makeScratchRoot();
  const resolver = createLocalResolver();

  const outer = makeGitRepo(join(root, "outer-repo"));
  const plainEmpty = join(outer, "plain-empty-dir");
  mkdirSync(plainEmpty, { recursive: true });
  const cloneWithNonRepoOrigin = makeGitRepo(join(root, "clone-of-empty"), plainEmpty);

  const fromOuter = await resolver.resolveProject({
    machineCode: LOCAL_MACHINE_CODE,
    hcMachineName: null,
    cwd: outer,
    machineConnected: true,
  });
  const fromClone = await resolver.resolveProject({
    machineCode: LOCAL_MACHINE_CODE,
    hcMachineName: null,
    cwd: cloneWithNonRepoOrigin,
    machineConnected: true,
  });

  expect(fromClone.kind).toBe("local");
  expect(fromClone.name).toBe("clone-of-empty");
  expect(fromClone.id).not.toBe(fromOuter.id);
});

it("preserves original case in project name from raw remote origin URL", async () => {
  const root = makeScratchRoot();
  const resolver = createLocalResolver();

  const mixedCaseRepo = makeGitRepo(
    join(root, "local-folder-name"),
    "https://example.com/Example-Org/Orca-Case-Test.git",
  );
  const resolved = await resolver.resolveProject({
    machineCode: LOCAL_MACHINE_CODE,
    hcMachineName: null,
    cwd: mixedCaseRepo,
    machineConnected: true,
  });

  expect(resolved.kind).toBe("remote_repo");
  expect(resolved.name).toBe("Orca-Case-Test");
});
