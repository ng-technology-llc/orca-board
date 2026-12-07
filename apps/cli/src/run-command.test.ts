import { CONTRACT_VERSION, contract, segment5Contract } from "@orca-board/contract";
import { expect, it } from "vitest";
import { routeCliArgv } from "./arg-router.ts";
import { CLI_EXIT_CODES } from "./exit-codes.ts";
import { generateCliCommands } from "./generator.ts";
import { CLI_DETAIL_I18N_KEYS } from "./messages.ts";
import {
  checkRunTerminalGuard,
  formatRunHelp,
  parseRunCommandArgs,
} from "./run-command.ts";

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
  });

  const agyWithDashDash = parseRunCommandArgs([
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
