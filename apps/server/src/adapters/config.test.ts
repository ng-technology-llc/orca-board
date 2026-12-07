import { expect, it } from "vitest";
import { ConfigValidationError, loadServerConfig } from "./config.ts";
import { DEFAULT_SERVER_PORT, resolveServerPaths } from "./paths.ts";

it("loads defaults and resolves XDG paths when ORCA_HOME is unset", () => {
  const config = loadServerConfig({
    env: {
      HOME: "/virtual/home",
      XDG_CONFIG_HOME: "/virtual/cfg",
      XDG_DATA_HOME: "/virtual/data",
      XDG_STATE_HOME: "/virtual/state",
    },
    readFileText: () => null,
  });
  expect(config.paths.isolated).toBe(false);
  expect(config.paths.configFile).toBe("/virtual/cfg/orca-board/config.toml");
  expect(config.paths.dbFile).toBe("/virtual/data/orca-board/orca-board.sqlite");
  expect(config.paths.lockFile).toBe("/virtual/state/orca-board/server.lock");
  expect(config.server.host).toBe("127.0.0.1");
  expect(config.server.port).toBe(DEFAULT_SERVER_PORT);
});

it("isolates all paths and derives a distinct port when ORCA_HOME is set", () => {
  const pathsA = resolveServerPaths({ env: { ORCA_HOME: "/tmp/orca-a" } });
  const pathsB = resolveServerPaths({ env: { ORCA_HOME: "/tmp/orca-b" } });
  expect(pathsA.isolated).toBe(true);
  expect(pathsA.configFile).toBe("/tmp/orca-a/config/config.toml");
  expect(pathsA.dbFile).toBe("/tmp/orca-a/data/orca-board.sqlite");
  expect(pathsA.lockFile).toBe("/tmp/orca-a/state/server.lock");
  expect(pathsA.defaultPort).not.toBe(DEFAULT_SERVER_PORT);
  expect(pathsA.defaultPort).not.toBe(pathsB.defaultPort);
});

it("merges file overrides and gives env variables highest precedence", () => {
  const toml = [
    "[server]",
    "port = 49001",
    "activity_throttle_ms = 250",
    "[[models]]",
    'role = "worker"',
    'provider = "anthropic"',
    'model = "claude-sonnet"',
    "max_concurrent = 4",
  ].join("\n");
  const config = loadServerConfig({
    env: {
      ORCA_HOME: "/tmp/orca-merge",
      ORCA_PORT: "49123",
      ORCA_HC_BIN: "/custom/bin/hc",
      ORCA_OWNER_TOKEN: "orca_test_owner_token_12345678901234567890",
    },
    readFileText: () => toml,
  });
  expect(config.server.port).toBe(49123);
  expect(config.server.activity_throttle_ms).toBe(250);
  expect(config.herdr.bin).toBe("/custom/bin/hc");
  expect(config.ownerTokenOverride).toBe("orca_test_owner_token_12345678901234567890");
  expect(config.models).toEqual([
    { role: "worker", provider: "anthropic", model: "claude-sonnet", max_concurrent: 4 },
  ]);
});

it("reports exact line and column for TOML syntax errors", () => {
  const brokenToml = ["[server]", "port = 47821", "bad_line === oops"].join("\n");
  let caught: unknown;
  try {
    loadServerConfig({
      env: { ORCA_HOME: "/tmp/orca-bad-toml" },
      readFileText: () => brokenToml,
    });
  } catch (err: unknown) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(ConfigValidationError);
  const validationErr = caught instanceof ConfigValidationError ? caught : null;
  expect(validationErr?.issues[0]?.line).toBe(3);
  expect(validationErr?.message).toContain(":3:");
});

it("reports exact line and hint when server.host violates loopback-only rule", () => {
  const invalidHostToml = ["# override config", "[server]", 'host = "0.0.0.0"'].join("\n");
  let caught: unknown;
  try {
    loadServerConfig({
      env: { ORCA_HOME: "/tmp/orca-bad-host" },
      readFileText: () => invalidHostToml,
    });
  } catch (err: unknown) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(ConfigValidationError);
  const validationErr = caught instanceof ConfigValidationError ? caught : null;
  expect(validationErr?.issues[0]?.line).toBe(3);
  expect(validationErr?.issues[0]?.path).toBe("server.host");
  expect(validationErr?.issues[0]?.hint).toContain("127.0.0.1");
});

it("rejects out-of-range ORCA_PORT with clear error", () => {
  expect(() =>
    loadServerConfig({
      env: { ORCA_HOME: "/tmp/orca-bad-port", ORCA_PORT: "70000" },
      readFileText: () => null,
    }),
  ).toThrow(ConfigValidationError);
});

it("loads hub limit defaults and validates [hub] TOML overrides", () => {
  const defaults = loadServerConfig({
    env: { ORCA_HOME: "/tmp/orca-hub-defaults" },
    readFileText: () => null,
  });
  expect(defaults.hub.stuck_alarm_minutes).toBe(30);
  expect(defaults.hub.max_wakes_per_role).toBe(30);
  expect(defaults.hub.max_bypass_turns_per_role).toBe(3);

  const overridden = loadServerConfig({
    env: { ORCA_HOME: "/tmp/orca-hub-override" },
    readFileText: () => ["[hub]", "stuck_alarm_minutes = 45", "max_bypass_turns_per_role = 5"].join("\n"),
  });
  expect(overridden.hub.stuck_alarm_minutes).toBe(45);
  expect(overridden.hub.max_bypass_turns_per_role).toBe(5);
});
