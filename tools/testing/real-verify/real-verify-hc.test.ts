import {
  HC_SESSION_ENV,
  HC_SOCKET_ENV,
  HC_TERMINAL_SOCKET_ENV,
} from "@orca-board/host-runtime";
import { expect, it } from "vitest";
import {
  HC_STOP_TIMEOUT_MS,
  assertSafeHcStopEnv,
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
