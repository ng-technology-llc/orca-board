import { expect, it } from "vitest";
import { fakeHcExecResult } from "../adapters/herdr-exec-test-fixture.ts";
import type { HerdrClientPort } from "../adapters/herdr-types.ts";
import { createNoopLogger } from "../adapters/logger.ts";
import {
  MAX_REPO_RESOLUTION_HOPS,
  parseLocalOriginTarget,
  resolveGitRepositoryProject,
  type GitCommandOutcome,
  type GitRunner,
} from "./project-resolver-git.ts";
import {
  buildProjectSummaryFromGit,
  createProjectResolver,
} from "./project-resolver.ts";

it("normalizes cross-machine git origin URLs and falls back to local projects without origin", () => {
  const ssh = buildProjectSummaryFromGit({
    machineCode: "m1",
    canonicalCwd: "/home/a/worktree-1",
    gitCommonDir: "/home/a/orca-board/.git",
    originUrl: "git@github.com:org/Orca-Board.git",
  });
  const https = buildProjectSummaryFromGit({
    machineCode: "m2",
    canonicalCwd: "/srv/orca-board",
    gitCommonDir: "/srv/orca-board/.git",
    originUrl: "https://github.com/org/orca-board",
  });
  expect(ssh).toEqual(https);
  expect(ssh.kind).toBe("remote_repo");
  expect(ssh.name).toBe("orca-board");

  const localOnly = buildProjectSummaryFromGit({
    machineCode: "m2",
    canonicalCwd: "/srv/scratch",
    gitCommonDir: null,
    originUrl: null,
  });
  expect(localOnly.kind).toBe("local");
  expect(localOnly.id.startsWith("local:m2:")).toBe(true);
  expect(localOnly.name).toBe("scratch");
});

it("skips remote machine.exec when machine is disconnected and caches successful remote resolutions", async () => {
  let execCalls = 0;
  const fakeClient: HerdrClientPort = {
    start: () => Promise.resolve(),
    listTerminals: () => Promise.resolve({ terminals: [], hidden_finished: 0, machines: [] }),
    listMachines: () => Promise.resolve([]),
    execOnMachine: (params) => {
      execCalls += 1;
      const isCommonDir = params.argv.includes("--git-common-dir");
      const out = isCommonDir ? "/remote/repo/.git" : "https://github.com/org/repo.git";
      return Promise.resolve(fakeHcExecResult({ stdout: out, ms: 10 }));
    },
    isConnected: () => true,
    close: () => Promise.resolve(),
  };

  const resolver = createProjectResolver({
    herdrClient: fakeClient,
    cacheTtlMs: 60_000,
    remoteExecTimeoutSeconds: 5,
    logger: createNoopLogger(),
  });

  // Disconnected machine must NOT invoke machine.exec and must not cache fallback
  const offlineProject = await resolver.resolveProject({
    machineCode: "m2",
    hcMachineName: "box",
    cwd: "/remote/repo",
    machineConnected: false,
  });
  expect(offlineProject.kind).toBe("local");
  expect(execCalls).toBe(0);

  // Connected machine invokes git twice once, then serves from cache
  const online1 = await resolver.resolveProject({
    machineCode: "m2",
    hcMachineName: "box",
    cwd: "/remote/repo",
    machineConnected: true,
  });
  const online2 = await resolver.resolveProject({
    machineCode: "m2",
    hcMachineName: "box",
    cwd: "/remote/repo",
    machineConnected: true,
  });
  expect(online1).toEqual(online2);
  expect(online1.kind).toBe("remote_repo");
  expect(execCalls).toBe(2);
});

it("does not cache fallback local project when remote machine.exec throws RPC error or times out (review #3)", async () => {
  let attempt = 0;
  const flakyClient: HerdrClientPort = {
    start: () => Promise.resolve(),
    listTerminals: () => Promise.resolve({ terminals: [], hidden_finished: 0, machines: [] }),
    listMachines: () => Promise.resolve([]),
    execOnMachine: (params) => {
      attempt += 1;
      if (attempt === 1) {
        return Promise.reject(new Error("herdr RPC timeout after 8000ms"));
      }
      const isCommonDir = params.argv.includes("--git-common-dir");
      const out = isCommonDir ? "/remote/repo/.git" : "git@github.com:org/repo.git";
      return Promise.resolve(fakeHcExecResult({ stdout: out, ms: 12 }));
    },
    isConnected: () => true,
    close: () => Promise.resolve(),
  };

  const resolver = createProjectResolver({
    herdrClient: flakyClient,
    cacheTtlMs: 300_000,
    remoteExecTimeoutSeconds: 5,
    logger: createNoopLogger(),
  });

  const first = await resolver.resolveProject({
    machineCode: "m2",
    hcMachineName: "box",
    cwd: "/remote/repo",
    machineConnected: true,
  });
  expect(first.kind).toBe("local");

  // Second call immediately after transient RPC failure MUST retry and resolve remote_repo
  const second = await resolver.resolveProject({
    machineCode: "m2",
    hcMachineName: "box",
    cwd: "/remote/repo",
    machineConnected: true,
  });
  expect(second.kind).toBe("remote_repo");
});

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
  expect(probedDirs).toEqual(["/repos/clone", "/repos/upstream"]);
  expect(outcome.cacheable).toBe(false);
  expect(outcome.project.kind).toBe("local");
  expect(outcome.project.name).toBe("clone");
});
