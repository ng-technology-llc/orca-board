import { ORPCError } from "@orpc/client";
import { ERROR_CODES } from "@orca-board/contract";
import { expect, it } from "vitest";
import { normalizeTransportError } from "./client.ts";
import {
  DEFAULT_API_PREFIX,
  DEFAULT_HOST,
  DEFAULT_PORT,
  deriveIsolatedPort,
  resolveCliConfig,
  resolveCliPaths,
} from "./config.ts";
import { CLI_EXIT_CODES, mapErrorCodeToExitCode } from "./exit-codes.ts";
import { CLI_DETAIL_I18N_KEYS } from "./messages.ts";
import { buildBoardOpenUrl, resolveBrowserCommand } from "./open-command.ts";
import { createDefaultCliDeps, runOrcaCli } from "./runner.ts";
import { executeServeCommand, type ServerLaunchSpec } from "./serve-command.ts";

it("maps every contract ErrorCode to a coarse exit code category", () => {
  const mapped = ERROR_CODES.map((code) => [code, mapErrorCodeToExitCode(code)]);
  expect(mapped).toEqual([
    ["UNAUTHORIZED", CLI_EXIT_CODES.AUTH],
    ["FORBIDDEN", CLI_EXIT_CODES.AUTH],
    ["CONTRACT_VERSION_MISMATCH", CLI_EXIT_CODES.VERSION_MISMATCH],
    ["INVALID_INPUT", CLI_EXIT_CODES.USAGE],
    ["AGENT_NOT_FOUND", CLI_EXIT_CODES.ERROR],
    ["INVALID_ONE_TIME_CODE", CLI_EXIT_CODES.AUTH],
    ["BACKEND_UNAVAILABLE", CLI_EXIT_CODES.BACKEND_UNAVAILABLE],
    ["INTERNAL_ERROR", CLI_EXIT_CODES.BACKEND_ERROR],
  ]);
});

it("isolates paths and derives distinct deterministic ports when ORCA_HOME is set", async () => {
  const pathsA = resolveCliPaths({ ORCA_HOME: "/tmp/orca-home-a" }, "/tmp/home");
  const pathsB = resolveCliPaths({ ORCA_HOME: "/tmp/orca-home-b" }, "/tmp/home");
  expect(pathsA.isolated).toBe(true);
  expect(pathsA.ownerTokenPath).toBe("/tmp/orca-home-a/data/owner-token");
  expect(pathsA.configFilePath).toBe("/tmp/orca-home-a/config/config.json");

  const portA = deriveIsolatedPort("/tmp/orca-home-a");
  const portB = deriveIsolatedPort("/tmp/orca-home-b");
  expect(portA).toBeGreaterThanOrEqual(48000);
  expect(portA).toBeLessThan(58000);
  expect(portA).not.toBe(DEFAULT_PORT);
  expect(portA).not.toBe(portB);
  expect(pathsB.isolated).toBe(true);

  const resolved = await resolveCliConfig({
    env: { ORCA_HOME: "/tmp/orca-home-a" },
    homeDir: "/tmp/home",
    readFileText: () => Promise.resolve(null),
  });
  expect(resolved.ok).toBe(true);
  expect(resolved.ok ? resolved.config.host : "").toBe(DEFAULT_HOST);
  expect(resolved.ok ? resolved.config.port : -1).toBe(portA);
  expect(resolved.ok ? resolved.config.apiPrefix : "").toBe(DEFAULT_API_PREFIX);
});

it("layers config.json and env overrides and rejects invalid config cleanly", async () => {
  const valid = await resolveCliConfig({
    env: { ORCA_HOME: "/tmp/orca-cfg", ORCA_PORT: "49123" },
    homeDir: "/tmp/home",
    readFileText: () =>
      Promise.resolve(JSON.stringify({ host: "127.0.0.1", port: 49000 })),
  });
  expect(valid.ok).toBe(true);
  expect(valid.ok ? valid.config.port : -1).toBe(49123);

  const broken = await resolveCliConfig({
    env: { ORCA_HOME: "/tmp/orca-cfg" },
    homeDir: "/tmp/home",
    readFileText: () => Promise.resolve('{"port": "bad"}'),
  });
  expect(broken.ok).toBe(false);
  expect(!broken.ok ? broken.failure.exitCode : -1).toBe(CLI_EXIT_CODES.USAGE);
  expect(!broken.ok ? broken.failure.envelope.error.detailKey : "").toBe(
    CLI_DETAIL_I18N_KEYS.INVALID_CONFIG,
  );
});

it("normalizes connection-refused errors with startCommand=orca serve and structured oRPC errors", () => {
  const connErr = new TypeError("fetch failed", {
    cause: Object.assign(new Error("connect ECONNREFUSED"), {
      code: "ECONNREFUSED",
    }),
  });
  const down = normalizeTransportError(connErr, "http://127.0.0.1:47130/api");
  expect(down.exitCode).toBe(CLI_EXIT_CODES.BACKEND_UNAVAILABLE);
  expect(down.envelope.error.code).toBe("BACKEND_UNAVAILABLE");
  expect(down.envelope.error.detailKey).toBe(CLI_DETAIL_I18N_KEYS.BACKEND_NOT_RUNNING);
  expect(down.envelope.error.params["startCommand"]).toBe("orca serve");

  const mismatch = normalizeTransportError(
    new ORPCError("CONTRACT_VERSION_MISMATCH", {
      defined: true,
      status: 426,
      data: {
        params: { clientVersion: "v1-a", serverVersion: "v1-b" },
        retryable: false,
        aiHint: "restart_cli",
      },
    }),
    "http://127.0.0.1:47130/api",
  );
  expect(mismatch.exitCode).toBe(CLI_EXIT_CODES.VERSION_MISMATCH);
  expect(mismatch.envelope.error.aiHint).toBe("restart_cli");
});

it("formats board open URL with #code fragment and resolves platform browser commands", () => {
  const url = buildBoardOpenUrl("http://127.0.0.1:47130/", "abc_123");
  expect(url).toBe("http://127.0.0.1:47130/#code=abc_123");
  expect(resolveBrowserCommand("darwin", url)).toEqual({ command: "open", args: [url] });
  expect(resolveBrowserCommand("linux", url)).toEqual({ command: "xdg-open", args: [url] });
  expect(resolveBrowserCommand("win32", url)).toEqual({
    command: "cmd",
    args: ["/c", "start", "", url],
  });
});

it("refuses orca serve inside herdr-core terminal and launches server outside terminal", async () => {
  const cfg = await resolveCliConfig({
    env: { ORCA_HOME: "/tmp/orca-serve-test" },
    homeDir: "/tmp/home",
    readFileText: () => Promise.resolve(null),
  });
  expect(cfg.ok).toBe(true);
  if (!cfg.ok) {
    return;
  }

  const launches: ServerLaunchSpec[] = [];
  const blocked = await executeServeCommand({
    env: { HC_TERMINAL_ID: "t9", ORCA_SERVER_ENTRY: "/tmp/fake-server.js" },
    config: cfg.config,
    fileExists: () => Promise.resolve(true),
    launchServer: (spec) => {
      launches.push(spec);
      return Promise.resolve(0);
    },
  });
  expect(blocked.ok).toBe(false);
  expect(launches).toHaveLength(0);
  expect(!blocked.ok ? blocked.failure.exitCode : -1).toBe(CLI_EXIT_CODES.AUTH);
  expect(!blocked.ok ? blocked.failure.envelope.error.detailKey : "").toBe(
    CLI_DETAIL_I18N_KEYS.SERVE_DISALLOWED_IN_TERMINAL,
  );

  const allowed = await executeServeCommand({
    env: { ORCA_HOME: "/tmp/orca-serve-test", ORCA_SERVER_ENTRY: "/tmp/fake-server.js" },
    config: cfg.config,
    fileExists: () => Promise.resolve(true),
    launchServer: (spec) => {
      launches.push(spec);
      return Promise.resolve(0);
    },
  });
  expect(allowed).toEqual({ ok: true, exitCode: CLI_EXIT_CODES.OK });
  expect(launches).toHaveLength(1);
  expect(launches[0]?.entryPath).toBe("/tmp/fake-server.js");
  expect(launches[0]?.env["ORCA_PORT"]).toBe(String(cfg.config.port));
});

it("routes help and errors through the injected bilingual translator", async () => {
  const stdout: string[] = [];
  const stderr: string[] = [];
  const deps = createDefaultCliDeps({
    env: { ORCA_HOME: "/tmp/orca-i18n-test" },
    homeDir: "/tmp/home",
    writeStdout: (text) => {
      stdout.push(text);
    },
    writeStderr: (text) => {
      stderr.push(text);
    },
    readFileText: () => Promise.resolve(null),
    resolveRealPath: () => Promise.resolve(null),
    fileExists: () => Promise.resolve(false),
    translator: (key) => `TR:${key}`,
  });

  const helpExit = await runOrcaCli(["--help"], deps);
  expect(helpExit).toBe(CLI_EXIT_CODES.OK);
  expect(stdout.join("")).toContain("TR:cli.help.usage_header");
  expect(stdout.join("")).toContain("TR:cli.help.command.open");

  const authExit = await runOrcaCli(["ls"], deps);
  expect(authExit).toBe(CLI_EXIT_CODES.AUTH);
  expect(stderr.join("")).toContain("TR:errors.message.unauthorized");
  expect(stderr.join("")).toContain("TR:cli.error.credential_missing");
});
