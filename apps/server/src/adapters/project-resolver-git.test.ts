import { expect, it } from "vitest";
import {
  MAX_REPO_RESOLUTION_HOPS,
  parseLocalOriginTarget,
  resolveGitRepositoryProject,
  type GitCommandOutcome,
  type GitRunner,
} from "./project-resolver-git.ts";

it("parses file URLs and local/relative origin targets while rejecting remote/unsafe origins", () => {
  expect(parseLocalOriginTarget("/tmp/alpha", "/tmp/beta")).toBe("/tmp/alpha");
  expect(parseLocalOriginTarget("../alpha", "/tmp/sub/beta")).toBe("/tmp/sub/alpha");
  expect(parseLocalOriginTarget("file:///tmp/alpha", "/tmp/beta")).toBe("/tmp/alpha");
  expect(parseLocalOriginTarget("file://localhost/tmp/dir%20a/alpha/", "/tmp/beta")).toBe("/tmp/dir a/alpha");
  expect(parseLocalOriginTarget("/tmp/dir:colon/alpha", "/tmp/beta")).toBe("/tmp/dir:colon/alpha");

  expect(parseLocalOriginTarget("https://github.com/org/repo.git", "/tmp/beta")).toBeNull();
  expect(parseLocalOriginTarget("git@github.com:org/repo.git", "/tmp/beta")).toBeNull();
  expect(parseLocalOriginTarget("ssh-alias:org/repo", "/tmp/beta")).toBeNull();
  expect(parseLocalOriginTarget("file://otherhost/tmp/alpha", "/tmp/beta")).toBeNull();
  expect(parseLocalOriginTarget("--upload-pack=evil", "/tmp/beta")).toBeNull();
  expect(parseLocalOriginTarget("C:\\repos\\alpha", "/tmp/beta")).toBeNull();
});

it("stops safely on local origin cycles and over-long chains without infinite loops", async () => {
  const origins = new Map<string, string>([
    ["/repos/a", "/repos/b"],
    ["/repos/b", "/repos/a"],
  ]);
  const cycleGit: GitRunner = (cwd, args): Promise<GitCommandOutcome> => {
    if (args.includes("get-url")) {
      const origin = origins.get(cwd);
      return Promise.resolve(
        origin !== undefined
          ? { ok: true, stdout: origin }
          : { ok: false, kind: "git_exit", reason: "no origin" },
      );
    }
    if (args.includes("--resolve-git-dir")) {
      return Promise.resolve({ ok: true, stdout: args[2] ?? "" });
    }
    return Promise.resolve({ ok: true, stdout: `${cwd}/.git` });
  };
  const cycleOutcome = await resolveGitRepositoryProject({
    machineCode: "m1",
    initialCommonDir: "/repos/a/.git",
    initialProbeCwd: "/repos/a",
    runGit: cycleGit,
  });
  expect(cycleOutcome.cacheable).toBe(true);
  expect(cycleOutcome.project.kind).toBe("local");
  expect(cycleOutcome.project.name).toBe("a");

  let stepCalls = 0;
  const chainGit: GitRunner = (cwd, args): Promise<GitCommandOutcome> => {
    if (args.includes("get-url")) {
      const idx = Number(cwd.replace("/repos/r", ""));
      return Promise.resolve({ ok: true, stdout: `/repos/r${String(idx + 1)}` });
    }
    if (args.includes("--resolve-git-dir")) {
      return Promise.resolve({ ok: true, stdout: args[2] ?? "" });
    }
    stepCalls += 1;
    return Promise.resolve({ ok: true, stdout: `${cwd}/.git` });
  };
  const chainOutcome = await resolveGitRepositoryProject({
    machineCode: "m1",
    initialCommonDir: "/repos/r0/.git",
    initialProbeCwd: "/repos/r0",
    runGit: chainGit,
  });
  expect(stepCalls).toBe(MAX_REPO_RESOLUTION_HOPS);
  expect(chainOutcome.cacheable).toBe(true);
  expect(chainOutcome.project.kind).toBe("local");
  expect(chainOutcome.project.name).toBe(`r${String(MAX_REPO_RESOLUTION_HOPS)}`);
});

it("treats non-repo origin directories inside an outer repo as dangling rather than merging into outer", async () => {
  const nonRepoTargetGit: GitRunner = (cwd, args): Promise<GitCommandOutcome> => {
    if (args.includes("get-url")) {
      return Promise.resolve({ ok: true, stdout: "/outer/plain-empty" });
    }
    if (args.includes("--resolve-git-dir")) {
      return Promise.resolve({ ok: false, kind: "git_exit", reason: "fatal: not a gitdir" });
    }
    return Promise.resolve({ ok: true, stdout: `${cwd}/.git` });
  };
  const outcome = await resolveGitRepositoryProject({
    machineCode: "m1",
    initialCommonDir: "/clone/.git",
    initialProbeCwd: "/clone",
    runGit: nonRepoTargetGit,
  });
  expect(outcome.cacheable).toBe(true);
  expect(outcome.project.kind).toBe("local");
  expect(outcome.project.name).toBe("clone");
});

it("marks resolution non-cacheable when a nested or local-origin probe fails transiently", async () => {
  const probedDirs: string[] = [];
  const transientGit: GitRunner = (cwd, args): Promise<GitCommandOutcome> => {
    probedDirs.push(cwd);
    if (args.includes("get-url")) {
      return Promise.resolve({ ok: true, stdout: "/repos/upstream" });
    }
    return Promise.resolve({ ok: false, kind: "transient", reason: "rpc_timeout" });
  };
  const outcome = await resolveGitRepositoryProject({
    machineCode: "m2",
    initialCommonDir: "/repos/clone/.git",
    initialProbeCwd: "/repos/clone",
    runGit: transientGit,
  });
  expect(probedDirs).toEqual(["/repos/clone", "/repos/clone"]);
  expect(outcome.cacheable).toBe(false);
  expect(outcome.project.kind).toBe("local");
  expect(outcome.project.name).toBe("clone");
});
