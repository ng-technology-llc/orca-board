import { expect, it, vi } from "vitest";
import {
  classifyGitExitReason,
  listGitRepoFiles,
  parseGitLsFilesOutput,
  parseGitRepoRootOutput,
  resolveGitRepoRoot,
} from "./git-repo-files-adapter.ts";
import { HerdrRpcError } from "./herdr-connection.ts";
import { fakeHcExecResult } from "./herdr-exec-test-fixture.ts";
import type { HerdrClientPort } from "./herdr-types.ts";
import { createNoopLogger } from "./logger.ts";

const DUMMY_OID = "0123456789abcdef0123456789abcdef01234567";

function stagedLine(tag: string, mode: string, path: string, stage = 0): string {
  return `${tag} ${mode} ${DUMMY_OID} ${String(stage)}\t${path}`;
}

function makeFakeHerdrClient(execOnMachine: HerdrClientPort["execOnMachine"]): HerdrClientPort {
  return {
    start: vi.fn(),
    close: () => Promise.resolve(),
    isConnected: () => true,
    listTerminals: vi.fn(),
    listMachines: vi.fn(),
    execOnMachine,
  };
}

it("parses valid absolute repo root and rejects empty, multiline, relative, NUL, or invalid UTF-8 output", () => {
  expect(parseGitRepoRootOutput(Buffer.from("/srv/repos/app\n", "utf8"))).toEqual({
    ok: true,
    root: "/srv/repos/app",
  });
  expect(parseGitRepoRootOutput(Buffer.from("/srv/repos/my app/\n", "utf8"))).toEqual({
    ok: true,
    root: "/srv/repos/my app",
  });
  expect(parseGitRepoRootOutput(Buffer.from("", "utf8"))).toEqual({
    ok: false,
    reason: "unreadable_git_output",
  });
  expect(parseGitRepoRootOutput(Buffer.from("relative/path\n", "utf8"))).toEqual({
    ok: false,
    reason: "unreadable_git_output",
  });
  expect(parseGitRepoRootOutput(Buffer.from("/a\n/b\n", "utf8"))).toEqual({
    ok: false,
    reason: "unreadable_git_output",
  });
  expect(parseGitRepoRootOutput(Buffer.from("/a\0b\n", "utf8"))).toEqual({
    ok: false,
    reason: "unreadable_git_output",
  });
  expect(parseGitRepoRootOutput(Buffer.from([0x2f, 0xff, 0xfe, 0x0a]))).toEqual({
    ok: false,
    reason: "unreadable_git_output",
  });
});

it("parses -s -t -z output: excludes deleted files, gitlink submodules, skip-worktree, deduplicates conflicts", () => {
  expect(parseGitLsFilesOutput(Buffer.alloc(0))).toEqual({
    ok: true,
    paths: [],
    indexTruncated: false,
  });

  const entries = [
    "? fresh\tname.md",
    stagedLine("H", "100644", "src/a.ts", 1),
    stagedLine("M", "100644", "src/a.ts", 2),
    stagedLine("H", "100755", "bin/run.sh"),
    stagedLine("H", "120000", "docs/link.md"),
    stagedLine("H", "100644", "docs/my file.md"),
    stagedLine("H", "100644", "removed.txt"),
    stagedLine("R", "100644", "removed.txt"),
    stagedLine("H", "160000", "vendor/sub"),
    stagedLine("S", "100644", "sparse-skipped.txt"),
    "? dir/",
    "? .",
  ];
  expect(parseGitLsFilesOutput(Buffer.from(`${entries.join("\0")}\0`, "utf8"))).toEqual({
    ok: true,
    paths: ["fresh\tname.md", "src/a.ts", "bin/run.sh", "docs/link.md", "docs/my file.md"],
    indexTruncated: false,
  });
});

it("enforces file count, path length, stream truncation, and rejects malformed ls-files output", () => {
  expect(
    parseGitLsFilesOutput(Buffer.from(`${["? a.ts", "? b.ts", "? c.ts"].join("\0")}\0`, "utf8"), {
      maxFiles: 2,
    }),
  ).toEqual({ ok: true, paths: ["a.ts", "b.ts"], indexTruncated: true });

  expect(
    parseGitLsFilesOutput(
      Buffer.from(`${["? short.ts", "? very-long-name.ts", "? ok.ts"].join("\0")}\0`, "utf8"),
      { maxPathLength: 10 },
    ),
  ).toEqual({ ok: true, paths: ["short.ts", "ok.ts"], indexTruncated: true });

  expect(
    parseGitLsFilesOutput(Buffer.from("? one.ts\0? two.ts\0? partial-cut", "utf8"), {
      streamTruncated: true,
    }),
  ).toEqual({ ok: true, paths: ["one.ts", "two.ts"], indexTruncated: true });

  expect(parseGitLsFilesOutput(Buffer.from("? missing-nul", "utf8"))).toEqual({
    ok: false,
    reason: "unreadable_git_output",
  });
  expect(parseGitLsFilesOutput(Buffer.from("garbage-without-tag\0", "utf8"))).toEqual({
    ok: false,
    reason: "unreadable_git_output",
  });
  expect(parseGitLsFilesOutput(Buffer.from([0x3f, 0x20, 0x61, 0xff, 0x00]))).toEqual({
    ok: false,
    reason: "unreadable_git_output",
  });
});

it("classifies git exit codes into not_in_git_repo, git_not_found, and git_command_failed", () => {
  expect(
    classifyGitExitReason("rev_parse", 128, "fatal: not a git repository (or any of the parent directories): .git"),
  ).toBe("not_in_git_repo");
  expect(
    classifyGitExitReason("rev_parse", 128, "fatal: this operation must be run in a work tree"),
  ).toBe("not_in_git_repo");
  expect(
    classifyGitExitReason("rev_parse", 128, "fatal: detected dubious ownership in repository"),
  ).toBe("git_command_failed");
  expect(classifyGitExitReason("ls_files", 128, "fatal: index file corrupt")).toBe("git_command_failed");
  expect(classifyGitExitReason("rev_parse", 127, "git: not found")).toBe("git_not_found");
});

it("runs remote rev-parse and ls-files through dedicated herdr exec and maps timeouts", async () => {
  const execMock = vi.fn<HerdrClientPort["execOnMachine"]>();
  const target = {
    herdrClient: makeFakeHerdrClient(execMock),
    machineName: "box2",
    machineCode: "m2",
    cwd: "/remote/repo/sub",
    timeoutSeconds: 5,
    logger: createNoopLogger(),
  } as const;

  execMock.mockResolvedValueOnce(fakeHcExecResult({ stdout: "/remote/repo\n" }));
  expect(await resolveGitRepoRoot(target)).toEqual({ ok: true, root: "/remote/repo" });
  expect(execMock).toHaveBeenCalledWith(
    expect.objectContaining({
      machineName: "box2",
      machineCode: "m2",
      dedicated: true,
      cwd: "/remote/repo/sub",
      argv: ["git", "rev-parse", "--show-toplevel"],
      timeoutSeconds: 5,
    }),
  );

  execMock.mockResolvedValueOnce(
    fakeHcExecResult({ stdout: `${stagedLine("H", "100644", "a.ts")}\0? b/c.ts\0` }),
  );
  expect(await listGitRepoFiles({ ...target, cwd: "/remote/repo" })).toEqual({
    ok: true,
    paths: ["a.ts", "b/c.ts"],
    indexTruncated: false,
  });
  expect(execMock).toHaveBeenLastCalledWith(
    expect.objectContaining({
      argv: ["git", "ls-files", "--cached", "--others", "--deleted", "--exclude-standard", "-s", "-t", "-z"],
    }),
  );

  execMock.mockResolvedValueOnce(fakeHcExecResult({ timedOut: true, code: null }));
  expect(await listGitRepoFiles({ ...target, cwd: "/remote/repo" })).toEqual({
    ok: false,
    code: "AGENT_FILES_UNAVAILABLE",
    reason: "git_timed_out",
  });
});

it("distinguishes remote spawn_failed git_not_found vs missing cwd and maps unreachable", async () => {
  const execMock = vi.fn<HerdrClientPort["execOnMachine"]>();
  const target = {
    herdrClient: makeFakeHerdrClient(execMock),
    machineName: "box2",
    machineCode: "m2",
    cwd: "/remote/missing",
    timeoutSeconds: 5,
    logger: createNoopLogger(),
  } as const;

  execMock
    .mockRejectedValueOnce(new HerdrRpcError(-32000, "spawn failed", { kind: "spawn_failed" }))
    .mockRejectedValueOnce(new HerdrRpcError(-32000, "spawn failed", { kind: "spawn_failed" }));
  expect(await resolveGitRepoRoot(target)).toEqual({
    ok: false,
    code: "AGENT_FILES_UNAVAILABLE",
    reason: "git_not_found",
  });

  execMock
    .mockRejectedValueOnce(new HerdrRpcError(-32000, "spawn failed", { kind: "spawn_failed" }))
    .mockResolvedValueOnce(fakeHcExecResult({ stdout: "git version 2.45.0\n", code: 0 }));
  expect(await resolveGitRepoRoot(target)).toEqual({
    ok: false,
    code: "AGENT_FILES_UNAVAILABLE",
    reason: "terminal_cwd_unavailable",
  });

  execMock.mockRejectedValueOnce(new HerdrRpcError(-32000, "offline", { kind: "unreachable" }));
  expect(await resolveGitRepoRoot(target)).toEqual({
    ok: false,
    code: "MACHINE_UNREACHABLE",
    machineCode: "m2",
  });
});
