import { mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  HC_SESSION_ENV,
  HC_SOCKET_ENV,
  HC_TERMINAL_SOCKET_ENV,
  REAL_VERIFY_RUNTIME_DIR_PREFIX,
} from "@orca-board/host-runtime";
import { expect, it } from "vitest";
import {
  HC_STOP_TIMEOUT_MS,
  assertSafeHcStopEnv,
  assertSafeOwnedRuntimeDir,
  cleanSafeOwnedRuntimeDir,
  ensureSafeOwnedRuntimeDir,
  resolveHcStopClose,
} from "./real-verify-hc.ts";

it("accepts only matching orca-verify session env without redirecting sockets", () => {
  const safeSession = "orca-verify-01234567";
  expect(
    assertSafeHcStopEnv({
      hcSession: safeSession,
      verifyEnv: { [HC_SESSION_ENV]: safeSession },
    }),
  ).toBeNull();

  expect(
    assertSafeHcStopEnv({
      hcSession: "default",
      verifyEnv: { [HC_SESSION_ENV]: "default" },
    }),
  ).toContain(HC_SESSION_ENV);
  expect(
    assertSafeHcStopEnv({
      hcSession: safeSession,
      verifyEnv: { [HC_SESSION_ENV]: "" },
    }),
  ).toContain(HC_SESSION_ENV);
  expect(
    assertSafeHcStopEnv({
      hcSession: safeSession,
      verifyEnv: { [HC_SESSION_ENV]: "orca-verify-ffffffff" },
    }),
  ).toContain(HC_SESSION_ENV);
  expect(
    assertSafeHcStopEnv({
      hcSession: safeSession,
      verifyEnv: {
        [HC_SESSION_ENV]: safeSession,
        [HC_SOCKET_ENV]: "/tmp/default.sock",
      },
    }),
  ).toContain(HC_SOCKET_ENV);
  expect(
    assertSafeHcStopEnv({
      hcSession: safeSession,
      verifyEnv: {
        [HC_SESSION_ENV]: safeSession,
        [HC_TERMINAL_SOCKET_ENV]: "/tmp/default.sock",
      },
    }),
  ).toContain(HC_TERMINAL_SOCKET_ENV);
});

it("classifies hc server stop exit outcomes including timeout and non-zero status", () => {
  expect(resolveHcStopClose(0, null, false, "")).toEqual({ kind: "stopped" });
  expect(resolveHcStopClose(3, null, false, "boom\n")).toEqual({
    kind: "failed",
    exitCode: 3,
    reason: "exit code 3: boom",
  });
  expect(resolveHcStopClose(null, "SIGTERM", false, "")).toEqual({
    kind: "failed",
    exitCode: 128,
    reason: "signal SIGTERM",
  });
  expect(resolveHcStopClose(null, "SIGKILL", true, "")).toEqual({
    kind: "failed",
    exitCode: 1,
    reason: `timed out after ${String(HC_STOP_TIMEOUT_MS)}ms`,
  });
});

it("creates, cleans, and refuses symlinked or out-of-root owned runtime dirs", async () => {
  const scratchRoot = await mkdtemp(join(tmpdir(), "orca-rt-test-"));
  const outside = await mkdtemp(join(tmpdir(), "orca-rt-outside-"));
  try {
    const validDir = join(scratchRoot, `${REAL_VERIFY_RUNTIME_DIR_PREFIX}501-deadbeef`);
    expect(await assertSafeOwnedRuntimeDir(validDir, scratchRoot)).toEqual({ ok: true, exists: false });
    expect(await ensureSafeOwnedRuntimeDir(validDir, scratchRoot)).toEqual({ ok: true });
    expect(await assertSafeOwnedRuntimeDir(validDir, scratchRoot)).toEqual({ ok: true, exists: true });
    expect(await cleanSafeOwnedRuntimeDir(validDir, scratchRoot)).toEqual({ ok: true });
    expect(await assertSafeOwnedRuntimeDir(validDir, scratchRoot)).toEqual({ ok: true, exists: false });

    const linkedDir = join(scratchRoot, `${REAL_VERIFY_RUNTIME_DIR_PREFIX}501-cafebabe`);
    await symlink(outside, linkedDir, "dir");
    const linkCheck = await assertSafeOwnedRuntimeDir(linkedDir, scratchRoot);
    expect(linkCheck.ok).toBe(false);
    expect((await cleanSafeOwnedRuntimeDir(linkedDir, scratchRoot)).ok).toBe(false);

    const filePath = join(scratchRoot, `${REAL_VERIFY_RUNTIME_DIR_PREFIX}501-12345678`);
    await writeFile(filePath, "not-a-dir", "utf8");
    expect((await assertSafeOwnedRuntimeDir(filePath, scratchRoot)).ok).toBe(false);

    const wrongPrefix = join(scratchRoot, "other-dir");
    expect((await assertSafeOwnedRuntimeDir(wrongPrefix, scratchRoot)).ok).toBe(false);
  } finally {
    await rm(scratchRoot, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});
