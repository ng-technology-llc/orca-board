import { CONTRACT_VERSION, CONTRACT_VERSION_HEADER, contract, parseJson, segment5Contract } from "@orca-board/contract";
import { expect, it } from "vitest";
import { z } from "zod";
import { routeCliArgv } from "./arg-router.ts";
import { resolveCliConfig } from "./config.ts";
import { CLI_EXIT_CODES } from "./exit-codes.ts";
import { generateCliCommands } from "./generator.ts";
import { CLI_DETAIL_I18N_KEYS } from "./messages.ts";
import {
  checkRunTerminalGuard,
  executeRunCommand,
  formatRunHelp,
  parseRunCommandArgs,
} from "./run-command.ts";
import { executeServeCommand, type ServerLaunchSpec } from "./serve-command.ts";

it("parses orca run options before provider and forwards all provider args verbatim", () => {
  const claudeParsed = parseRunCommandArgs([
    "--on", "remote-box",
    "--cwd", "/srv/app",
    "--name", "worker-1",
    "--hook-url", "https://backend.example.invalid/api",
    "--worker",
    "claude",
    "--permission-mode", "default",
    "--help",
  ]);
  expect(claudeParsed).toEqual({
    ok: true,
    help: false,
    provider: "claude_code",
    providerArgs: ["--permission-mode", "default", "--help"],
    machine: "remote-box",
    cwd: "/srv/app",
    name: "worker-1",
    hookBackendUrl: "https://backend.example.invalid/api",
    isWorkerRole: true,
    allowUnisolatedFallback: false,
  });

  const agyWithDashDash = parseRunCommandArgs([
    "--allow-unisolated",
    "agy",
    "--",
    "--model", "Gemini 4 Neon",
  ]);
  expect(agyWithDashDash).toEqual({
    ok: true,
    help: false,
    provider: "agy",
    providerArgs: ["--model", "Gemini 4 Neon"],
    isWorkerRole: false,
    allowUnisolatedFallback: true,
  });

  const helpBeforeProvider = parseRunCommandArgs(["--help"]);
  expect(helpBeforeProvider).toEqual({ ok: true, help: true });
  expect(formatRunHelp(CONTRACT_VERSION)).toContain("orca run");

  const badProvider = parseRunCommandArgs(["codex"]);
  expect(badProvider.ok).toBe(false);
  expect(!badProvider.ok ? badProvider.failure.envelope.error.code : null).toBe(
    "LAUNCH_PROVIDER_UNSUPPORTED",
  );
  expect(!badProvider.ok ? badProvider.failure.exitCode : -1).toBe(
    CLI_EXIT_CODES.USAGE,
  );
});

it("blocks orca run inside herdr-core terminals and routes orca ask / questions commands", () => {
  expect(checkRunTerminalGuard({})).toBeNull();
  const blocked = checkRunTerminalGuard({ HC_TERMINAL_ID: "t5" });
  expect(blocked?.exitCode).toBe(CLI_EXIT_CODES.AUTH);
  expect(blocked?.envelope.error.detailKey).toBe(
    CLI_DETAIL_I18N_KEYS.RUN_DISALLOWED_IN_TERMINAL,
  );

  const commands = generateCliCommands(
    { ...contract, questions: segment5Contract.questions },
    { aliases: { "agents.list": [["ls"]], "questions.register": [["ask"]] } },
  );
  expect(commands.map((c) => c.keyPath)).toContain("questions.register");
  expect(commands.map((c) => c.keyPath)).toContain("questions.wait");
  expect(commands.map((c) => c.keyPath)).toContain("questions.cancel");
  expect(commands.map((c) => c.keyPath)).not.toContain("questions.answer");

  const askRoute = routeCliArgv(["ask", "--kind", "ask_user"], commands);
  expect(askRoute.ok && askRoute.match.kind === "generated" ? askRoute.match.command.keyPath : null).toBe(
    "questions.register",
  );
  const runRoute = routeCliArgv(["run", "claude", "--continue"], commands);
  expect(runRoute.ok && runRoute.match.kind === "builtin" ? runRoute.match.name : null).toBe("run");
});

it("executes orca run requests with correct payload/cwd rules and rejects inside herdr terminal or backend errors", async () => {
  const requests: Array<{ readonly url: string; readonly method: string; readonly headers: Headers; readonly body: string }> = [];
  const token = "orca_test_owner_token_0123456789abcdef0123456789";
  const okFetch = (req: Request): Promise<Response> => {
    return req.text().then((body) => {
      requests.push({ url: req.url, method: req.method, headers: req.headers, body });
      return new Response(
        JSON.stringify({
          agentId: "m1:t5", terminalId: "m1:t5", machineCode: "m1", hcAddress: "t5",
          provider: "claude_code", hookInstalled: true, credentialExpiresAt: "2026-12-14T00:00:00.000Z",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
  };
  const localRes = await executeRunCommand({
    router: segment5Contract, apiBaseUrl: "http://127.0.0.1:47821/api", token, contractVersion: CONTRACT_VERSION,
    fetchImpl: okFetch, env: {}, defaultCwd: "/work/local-repo", provider: "claude_code",
    providerArgs: ["--permission-mode", "default"], isWorkerRole: true, name: "w1",
  });
  expect(localRes.ok).toBe(true);
  expect(requests[0]?.headers.get(CONTRACT_VERSION_HEADER)).toBe(CONTRACT_VERSION);
  expect(requests[0]?.headers.get("authorization")).toBe(`Bearer ${token}`);
  const localBody = parseJson(requests[0]?.body ?? "{}", z.object({ provider: z.string(), cwd: z.string(), isWorkerRole: z.boolean(), name: z.string(), args: z.array(z.string()) }));
  expect(localBody).toEqual({ provider: "claude_code", cwd: "/work/local-repo", isWorkerRole: true, name: "w1", args: ["--permission-mode", "default"] });

  const remoteRes = await executeRunCommand({
    router: segment5Contract, apiBaseUrl: "http://127.0.0.1:47821/api", token, contractVersion: CONTRACT_VERSION,
    fetchImpl: okFetch, env: {}, defaultCwd: "/work/local-repo", provider: "agy",
    providerArgs: ["--model", "pro"], machine: "remote-box", isWorkerRole: false,
  });
  expect(remoteRes.ok).toBe(true);
  const remoteBody = parseJson(requests[1]?.body ?? "{}", z.record(z.string(), z.unknown()));
  expect("cwd" in remoteBody).toBe(false);
  expect(remoteBody["machine"]).toBe("remote-box");

  const blocked = await executeRunCommand({
    router: segment5Contract, apiBaseUrl: "http://127.0.0.1:47821/api", token, contractVersion: CONTRACT_VERSION,
    fetchImpl: okFetch, env: { HC_TERMINAL_ID: "t9" }, defaultCwd: "/work", provider: "claude_code",
    providerArgs: [], isWorkerRole: false,
  });
  expect(blocked.ok).toBe(false);
  expect(requests).toHaveLength(2);

  const errRes = await executeRunCommand({
    router: segment5Contract, apiBaseUrl: "http://127.0.0.1:47821/api", token, contractVersion: CONTRACT_VERSION,
    fetchImpl: () => Promise.resolve(new Response(JSON.stringify({ defined: true, code: "MACHINE_NOT_FOUND", status: 404, message: "missing", data: { params: { machine: "ghost" }, retryable: false, aiHint: "verify_machine_target" } }), { status: 404, headers: { "content-type": "application/json" } })),
    env: {}, defaultCwd: "/work", provider: "agy", providerArgs: [], machine: "ghost", isWorkerRole: false,
  });
  expect(errRes.ok).toBe(false);
  expect(!errRes.ok ? errRes.failure.envelope.error.code : null).toBe("MACHINE_NOT_FOUND");
});

it("Review #2: allowlists env vars passed from orca serve to backend child process", async () => {
  const cfg = await resolveCliConfig({ env: { ORCA_HOME: "/tmp/orca-serve-wl" }, homeDir: "/tmp/h", realHomeDir: "/tmp/h" });
  expect(cfg.ok).toBe(true);
  if (!cfg.ok) return;
  const launches: ServerLaunchSpec[] = [];
  const res = await executeServeCommand({
    env: {
      PATH: "/usr/bin", HOME: "/tmp/h", HC_SESSION: "iso-1", ORCA_HOME: "/tmp/orca-serve-wl",
      ORCA_SERVER_ENTRY: "/tmp/fake-server.js", SSH_AUTH_SOCK: "/tmp/ssh.sock",
      DBUS_SESSION_BUS_ADDRESS: "unix:path=/tmp/bus", GPG_AGENT_INFO: "g",
      GITHUB_TOKEN: "ghp_secret", GH_TOKEN: "gho_secret", ORCA_TOKEN: "tok",
    },
    config: cfg.config,
    fileExists: () => Promise.resolve(true),
    launchServer: (spec) => { launches.push(spec); return Promise.resolve(0); },
  });
  expect(res).toEqual({ ok: true, exitCode: CLI_EXIT_CODES.OK });
  expect(launches[0]?.env["SSH_AUTH_SOCK"]).toBeUndefined();
  expect(launches[0]?.env["DBUS_SESSION_BUS_ADDRESS"]).toBeUndefined();
  expect(launches[0]?.env["GPG_AGENT_INFO"]).toBeUndefined();
  expect(launches[0]?.env["GITHUB_TOKEN"]).toBeUndefined();
  expect(launches[0]?.env["GH_TOKEN"]).toBeUndefined();
  expect(launches[0]?.env["ORCA_TOKEN"]).toBeUndefined();
  expect(launches[0]?.env["HC_SESSION"]).toBe("iso-1");
  expect(launches[0]?.env["PATH"]).toBe("/usr/bin");
});
