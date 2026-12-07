import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  isServiceModeEnv,
  recordStartupFailure,
  sanitizeCliErrorMessage,
} from "./server-lifecycle.ts";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

it("detects ORCA_SERVICE_MODE=1 strictly", () => {
  expect(isServiceModeEnv({ ORCA_SERVICE_MODE: "1" })).toBe(true);
  expect(isServiceModeEnv({ ORCA_SERVICE_MODE: "0" })).toBe(false);
  expect(isServiceModeEnv({})).toBe(false);
});

it("sanitizes home paths and tokens in CLI error messages and startup failure logs", () => {
  const root = mkdtempSync(join(tmpdir(), "orca-lifecycle-test-"));
  tempDirs.push(root);
  const env = {
    HOME: "/home/alice-example",
    ORCA_HOME: join(root, "home"),
  };
  const err = new Error(
    "Failed reading /home/alice-example/.config/orca-board/config.toml with Bearer orca_secret_token_1234567890",
  );

  const sanitized = sanitizeCliErrorMessage(err, env);
  expect(sanitized).not.toContain("/home/alice-example");
  expect(sanitized).not.toContain("orca_secret_token_1234567890");
  expect(sanitized).toContain("~");
  expect(sanitized).toContain("[redacted]");

  const recorded = recordStartupFailure(err, env);
  expect(recorded).toBe(sanitized);

  const diagPath = join(root, "home", "state", "logs", "diagnostic.jsonl");
  const logText = readFileSync(diagPath, "utf8");
  expect(logText).toContain("server_startup_failed");
  expect(logText).not.toContain("/home/alice-example");
  expect(logText).not.toContain("orca_secret_token_1234567890");
});
