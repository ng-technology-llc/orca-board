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

it("parses NUL-delimited ls-files output with spaces, deduplicates conflicts, and enforces bounds", () => {
  expect(parseGitLsFilesOutput(Buffer.alloc(0))).toEqual({
    ok: true,
    paths: [],
    indexTruncated: false,
  });

  const payload = Buffer.from("src/a.ts\0src/a.ts\0docs/my file.md\0dir/\0.\0", "utf8");
  expect(parseGitLsFilesOutput(payload)).toEqual({
    ok: true,
    paths: ["src/a.ts", "docs/my file.md"],
    indexTruncated: false,
  });

  const capped = parseGitLsFilesOutput(
    Buffer.from("a.ts\0b.ts\0c.ts\0", "utf8"),
    { maxFiles: 2 },
  );
  expect(capped).toEqual({
    ok: true,
    paths: ["a.ts", "b.ts"],
    indexTruncated: true,
  });

  const overlong = parseGitLsFilesOutput(
    Buffer.from("short.ts\0very-long-name.ts\0ok.ts\0", "utf8"),
    { maxPathLength: 10 },
  );
  expect(overlong).toEqual({
    ok: true,
    paths: ["short.ts", "ok.ts"],
    indexTruncated: true,
  });

  // Stream truncated mid-entry: keeps complete entries and drops partial tail.
  const truncatedStream = parseGitLsFilesOutput(
    Buffer.from("one.ts\0two.ts\0partial-cut", "utf8"),
    { streamTruncated: true },
  );
  expect(truncatedStream).toEqual({
    ok: true,
    paths: ["one.ts", "two.ts"],
    indexTruncated: true,
  });

  // Non-truncated output missing trailing NUL is rejected as unreadable.
  expect(parseGitLsFilesOutput(Buffer.from("not-null-delimited", "utf8"))).toEqual({
    ok: false,
    reason: "unreadable_git_output",
  });

  // Invalid UTF-8 bytes inside an entry are rejected as unreadable.
  expect(parseGitLsFilesOutput(Buffer.from([0x61, 0xff, 0x00]))).toEqual({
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

it("maps remote herdr exec results and RPC errors for resolveGitRepoRoot and listGitRepoFiles", async () => {
  const execMock = vi.fn<HerdrClientPort["execOnMachine"]>();
  const herdrClient = makeFakeHerdrClient(execMock);
  const logger = createNoopLogger();
  const baseTarget = {
    herdrClient,
    machineName: "box2",
    machineCode: "m2",
    cwd: "/remote/repo/sub",
    timeoutSeconds: 5,
    logger,
  } as const;

  execMock.mockResolvedValueOnce(fakeHcExecResult({ stdout: "/remote/repo\n" }));
  expect(await resolveGitRepoRoot(baseTarget)).toEqual({ ok: true, root: "/remote/repo" });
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

  execMock.mockResolvedValueOnce(fakeHcExecResult({ stdout: "a.ts\0b/c.ts\0" }));
  expect(await listGitRepoFiles({ ...baseTarget, cwd: "/remote/repo" })).toEqual({
    ok: true,
    paths: ["a.ts", "b/c.ts"],
    indexTruncated: false,
  });

  execMock.mockResolvedValueOnce(fakeHcExecResult({ timedOut: true, code: null }));
  expect(await listGitRepoFiles({ ...baseTarget, cwd: "/remote/repo" })).toEqual({
    ok: false,
    code: "AGENT_FILES_UNAVAILABLE",
    reason: "git_timed_out",
  });

  execMock.mockRejectedValueOnce(new HerdrRpcError(-32000, "spawn failed", { kind: "spawn_failed" }));
  expect(await resolveGitRepoRoot(baseTarget)).toEqual({
    ok: false,
    code: "AGENT_FILES_UNAVAILABLE",
    reason: "git_not_found",
  });

  execMock.mockRejectedValueOnce(new HerdrRpcError(-32000, "offline", { kind: "unreachable" }));
  expect(await resolveGitRepoRoot(baseTarget)).toEqual({
    ok: false,
    code: "MACHINE_UNREACHABLE",
    machineCode: "m2",
  });
});
