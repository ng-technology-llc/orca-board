import { parseJson } from "@orca-board/contract";
import { expect, it } from "vitest";
import { z } from "zod";
import { CLI_EXIT_CODES } from "./exit-codes.ts";
import { createDefaultCliDeps, runOrcaCli } from "./runner.ts";
import { parseServiceCommandArgs } from "./service-command.ts";
import type { CommandExecResult, ServicePlatformAdapter } from "./service-platform.ts";

interface FakeServiceHarness {
  readonly files: Map<string, { readonly content: string; readonly mode: number }>;
  readonly commands: string[];
  readonly adapter: ServicePlatformAdapter;
  setHealth(payload: { ok: boolean; shuttingDown?: boolean; pid?: number; startedAt?: string } | null): void;
}

function createFakeServiceHarness(params: {
  readonly platform: NodeJS.Platform;
  readonly entryPath?: string;
  readonly onCommand: (bin: string, args: readonly string[]) => CommandExecResult;
}): FakeServiceHarness {
  const files = new Map<string, { readonly content: string; readonly mode: number }>();
  if (params.entryPath !== undefined) {
    files.set(params.entryPath, { content: "", mode: 0o644 });
  }
  const commands: string[] = [];
  let healthState: { ok: boolean; shuttingDown?: boolean; pid?: number; startedAt?: string } | null = null;
  let fakeNow = 1_700_000_000_000;

  const adapter: ServicePlatformAdapter = {
    platform: params.platform,
    execPath: params.platform === "darwin" ? "/opt/homebrew/bin/node" : "/usr/bin/node",
    getUid: () => 501,
    runCommand(bin, args) {
      commands.push(`${bin} ${args.join(" ")}`);
      return Promise.resolve(params.onCommand(bin, args));
    },
    writeFileAtomic(filePath, content, mode) {
      files.set(filePath, { content, mode });
      return Promise.resolve();
    },
    readFileIfExists(filePath) {
      return Promise.resolve(files.get(filePath)?.content ?? null);
    },
    removeFileIfExists(filePath) {
      return Promise.resolve(files.delete(filePath));
    },
    fileExists(filePath) {
      return Promise.resolve(files.has(filePath));
    },
    fetchImpl() {
      if (healthState === null) return Promise.reject(new Error("ECONNREFUSED"));
      return Promise.resolve(
        new Response(JSON.stringify({ contractVersion: "test-v1", ...healthState }), {
          status: healthState.ok ? 200 : 503,
          headers: { "content-type": "application/json" },
        }),
      );
    },
    sleep(ms) {
      fakeNow += ms;
      return Promise.resolve();
    },
    nowMs: () => fakeNow,
  };
  return {
    files,
    commands,
    adapter,
    setHealth(next) {
      healthState = next;
    },
  };
}

function createMemoryCliDeps(params: {
  readonly env: Readonly<Record<string, string | undefined>>;
  readonly homeDir: string;
  readonly adapter: ServicePlatformAdapter;
}) {
  let stdout = "";
  let stderr = "";
  const deps = createDefaultCliDeps({
    env: params.env,
    homeDir: params.homeDir,
    realHomeDir: params.homeDir,
    writeStdout: (t) => { stdout += t; },
    writeStderr: (t) => { stderr += t; },
    readFileOutcome: () => Promise.resolve({ ok: false, kind: "not_found", code: "ENOENT" }),
    serviceAdapter: params.adapter,
  });
  return { deps, getStdout: () => stdout, getStderr: () => stderr };
}

it("validates service args, shows help, and blocks execution inside herdr-core terminals", async () => {
  expect(parseServiceCommandArgs([]).ok).toBe(true);
  expect(parseServiceCommandArgs(["bogus"]).ok).toBe(false);
  expect(parseServiceCommandArgs(["install", "--timeout-ms", "50"]).ok).toBe(false);
  expect(parseServiceCommandArgs(["install", "--timeout-ms", "abc"]).ok).toBe(false);

  const harness = createFakeServiceHarness({
    platform: "linux",
    onCommand: () => ({ exitCode: 0, stdout: "", stderr: "", timedOut: false, spawnErrorCode: null }),
  });

  const helpRun = createMemoryCliDeps({ env: { ORCA_LANG: "en" }, homeDir: "/home/alice", adapter: harness.adapter });
  expect(await runOrcaCli(["--help"], helpRun.deps)).toBe(CLI_EXIT_CODES.OK);
  expect(helpRun.getStdout()).toContain("service");

  const svcHelp = createMemoryCliDeps({ env: { ORCA_LANG: "en" }, homeDir: "/home/alice", adapter: harness.adapter });
  expect(await runOrcaCli(["service", "--help"], svcHelp.deps)).toBe(CLI_EXIT_CODES.OK);
  expect(svcHelp.getStdout()).toContain("orca service <install|uninstall|status|restart>");

  const blockedRun = createMemoryCliDeps({
    env: { ORCA_LANG: "en", HC_TERMINAL_ID: "t1" },
    homeDir: "/home/alice",
    adapter: harness.adapter,
  });
  expect(await runOrcaCli(["service", "status"], blockedRun.deps)).toBe(CLI_EXIT_CODES.AUTH);
  expect(blockedRun.getStderr()).toContain("FORBIDDEN");

  const winHarness = createFakeServiceHarness({
    platform: "win32",
    onCommand: () => ({ exitCode: 0, stdout: "", stderr: "", timedOut: false, spawnErrorCode: null }),
  });
  const winRun = createMemoryCliDeps({ env: { ORCA_LANG: "en" }, homeDir: "/home/alice", adapter: winHarness.adapter });
  expect(await runOrcaCli(["service", "status"], winRun.deps)).toBe(CLI_EXIT_CODES.USAGE);
  expect(winRun.getStderr()).toContain("win32");
});

it("manages Linux systemd user service install, status, restart, and uninstall", async () => {
  let active = false;
  let currentPid = 1001;
  const entry = "/opt/orca/server/index.js";
  const harness = createFakeServiceHarness({
    platform: "linux",
    entryPath: entry,
    onCommand(bin, args) {
      if (bin === "loginctl") return { exitCode: 0, stdout: "Linger=no\n", stderr: "", timedOut: false, spawnErrorCode: null };
      const sub = args[1];
      if (sub === "is-active") {
        return { exitCode: active ? 0 : 3, stdout: active ? "active\n" : "inactive\n", stderr: "", timedOut: false, spawnErrorCode: null };
      }
      if (sub === "start" || sub === "restart") {
        active = true;
        if (sub === "restart") currentPid += 1;
        harness.setHealth({ ok: true, shuttingDown: false, pid: currentPid, startedAt: "2026-12-06T10:00:00.000Z" });
        return { exitCode: 0, stdout: "", stderr: "", timedOut: false, spawnErrorCode: null };
      }
      if (sub === "disable") {
        active = false;
        harness.setHealth(null);
        return { exitCode: 0, stdout: "", stderr: "", timedOut: false, spawnErrorCode: null };
      }
      if (sub === "show") {
        const stateLines = active
          ? `ActiveState=active\nSubState=running\nMainPID=${String(currentPid)}`
          : "ActiveState=inactive\nSubState=dead\nMainPID=0";
        return { exitCode: 0, stdout: `LoadState=loaded\n${stateLines}\nUnitFileState=enabled\nExecMainStatus=0\n`, stderr: "", timedOut: false, spawnErrorCode: null };
      }
      return { exitCode: 0, stdout: "", stderr: "", timedOut: false, spawnErrorCode: null };
    },
  });
  const env = { ORCA_LANG: "en", ORCA_SERVER_ENTRY: entry, ORCA_HOME: "/tmp/orca-linux-iso" };

  const installRun = createMemoryCliDeps({ env, homeDir: "/home/alice", adapter: harness.adapter });
  expect(await runOrcaCli(["service", "install", "--name", "orca-tmp"], installRun.deps)).toBe(CLI_EXIT_CODES.OK);
  const installed = parseJson(installRun.getStdout(), z.object({ action: z.string(), pid: z.number(), lingerEnabled: z.boolean(), hints: z.array(z.string()), serviceFile: z.string(), envFile: z.string() }));
  expect(installed).toMatchObject({ action: "install", pid: 1001, lingerEnabled: false, hints: ["loginctl enable-linger"] });
  expect(harness.files.get(installed.envFile)?.mode).toBe(0o600);
  expect(harness.files.get(installed.serviceFile)?.mode).toBe(0o644);

  const statusRun = createMemoryCliDeps({ env, homeDir: "/home/alice", adapter: harness.adapter });
  expect(await runOrcaCli(["service", "status", "--name", "orca-tmp"], statusRun.deps)).toBe(CLI_EXIT_CODES.OK);
  expect(parseJson(statusRun.getStdout(), z.object({ installed: z.boolean(), running: z.boolean(), healthy: z.boolean(), pid: z.number() }))).toEqual({ installed: true, running: true, healthy: true, pid: 1001 });

  const restartRun = createMemoryCliDeps({ env, homeDir: "/home/alice", adapter: harness.adapter });
  expect(await runOrcaCli(["service", "restart", "--name", "orca-tmp"], restartRun.deps)).toBe(CLI_EXIT_CODES.OK);
  expect(parseJson(restartRun.getStdout(), z.object({ action: z.string(), previousPid: z.number(), pid: z.number() }))).toEqual({ action: "restart", previousPid: 1001, pid: 1002 });

  const uninstallRun = createMemoryCliDeps({ env, homeDir: "/home/alice", adapter: harness.adapter });
  expect(await runOrcaCli(["service", "uninstall", "--name", "orca-tmp"], uninstallRun.deps)).toBe(CLI_EXIT_CODES.OK);
  expect(harness.files.has(installed.serviceFile)).toBe(false);
  expect(harness.files.has(installed.envFile)).toBe(false);

  const restartMissing = createMemoryCliDeps({ env, homeDir: "/home/alice", adapter: harness.adapter });
  expect(await runOrcaCli(["service", "restart", "--name", "orca-tmp"], restartMissing.deps)).toBe(CLI_EXIT_CODES.BACKEND_UNAVAILABLE);
});

it("manages macOS launchd service lifecycle with user-domain fallback and kickstart restart", async () => {
  let loaded = false;
  let currentPid = 2001;
  const entry = "/opt/orca/server/index.js";
  const harness = createFakeServiceHarness({
    platform: "darwin",
    entryPath: entry,
    onCommand(...[, args]) {
      const sub = args[0];
      const target = args[1] ?? "";
      if (sub === "print" && target === "gui/501") return { exitCode: 113, stdout: "", stderr: "Could not find domain", timedOut: false, spawnErrorCode: null };
      if (sub === "print" && target === "user/501") return { exitCode: 0, stdout: "domain ok\n", stderr: "", timedOut: false, spawnErrorCode: null };
      if (sub === "print") return loaded ? { exitCode: 0, stdout: `\tstate = running\n\tpid = ${String(currentPid)}\n`, stderr: "", timedOut: false, spawnErrorCode: null } : { exitCode: 113, stdout: "", stderr: "not found", timedOut: false, spawnErrorCode: null };
      if (sub === "bootstrap") {
        loaded = true;
        currentPid += 1;
        harness.setHealth({ ok: true, shuttingDown: false, pid: currentPid, startedAt: "2026-12-06T10:00:00.000Z" });
      }
      if (sub === "bootout") { loaded = false; harness.setHealth(null); }
      return { exitCode: 0, stdout: "", stderr: "", timedOut: false, spawnErrorCode: null };
    },
  });
  const env = { ORCA_LANG: "en", ORCA_SERVER_ENTRY: entry, ORCA_HOME: "/tmp/orca-mac-iso" };

  const installRun = createMemoryCliDeps({ env, homeDir: "/Users/alice", adapter: harness.adapter });
  expect(await runOrcaCli(["service", "install", "--name", "orca-mac-tmp"], installRun.deps)).toBe(CLI_EXIT_CODES.OK);
  const installed = parseJson(installRun.getStdout(), z.object({ domain: z.string(), hints: z.array(z.string()), pid: z.number(), serviceFile: z.string() }));
  expect(installed).toMatchObject({ domain: "user/501", hints: ["launchd-user-domain-fallback"], pid: 2002 });
  expect(harness.files.get(installed.serviceFile)?.mode).toBe(0o600);

  const restartRun = createMemoryCliDeps({ env, homeDir: "/Users/alice", adapter: harness.adapter });
  expect(await runOrcaCli(["service", "restart", "--name", "orca-mac-tmp"], restartRun.deps)).toBe(CLI_EXIT_CODES.OK);
  expect(parseJson(restartRun.getStdout(), z.object({ previousPid: z.number(), pid: z.number() }))).toEqual({ previousPid: 2002, pid: 2003 });
  expect(harness.commands.some((c) => c.startsWith("launchctl bootout user/501/"))).toBe(true);
  expect(harness.commands.some((c) => c.startsWith("launchctl bootstrap user/501 "))).toBe(true);

  const uninstallRun = createMemoryCliDeps({ env, homeDir: "/Users/alice", adapter: harness.adapter });
  expect(await runOrcaCli(["service", "uninstall", "--name", "orca-mac-tmp"], uninstallRun.deps)).toBe(CLI_EXIT_CODES.OK);
  expect(harness.files.has(installed.serviceFile)).toBe(false);
});
