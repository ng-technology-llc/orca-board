import {
  SLASH_COMMANDS_MAX_COUNT,
  SLASH_COMMAND_ARGUMENT_HINT_MAX_LENGTH,
  SLASH_COMMAND_DESCRIPTION_MAX_LENGTH,
  SLASH_COMMAND_MAX_ALIASES,
  SLASH_COMMAND_NAME_MAX_LENGTH,
  parseJson,
} from "@orca-board/contract";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import {
  parseSlashCommandsControlResponse,
  probeClaudeSlashCommands,
} from "./claude-slash-commands-probe.ts";
import { CLAUDE_SLASH_COMMANDS_PROBE_ARGS } from "./herdr-actions.ts";
import { HerdrRpcError } from "./herdr-connection.ts";
import { fakeHcExecResult } from "./herdr-exec-test-fixture.ts";
import type { HerdrClientPort, RemoteExecParams } from "./herdr-types.ts";
import { createNoopLogger } from "./logger.ts";

function makeFakeClient(
  execImpl: (params: RemoteExecParams) => ReturnType<HerdrClientPort["execOnMachine"]>,
): HerdrClientPort {
  return {
    start: vi.fn(),
    listTerminals: vi.fn(),
    listMachines: vi.fn(),
    execOnMachine: execImpl,
    isConnected: () => true,
    close: () => Promise.resolve(),
  };
}

function buildOverlongCommandsFixture() {
  return [...Array(SLASH_COMMANDS_MAX_COUNT + 5).keys()].map((index) => {
    if (index === 0) {
      return {
        name: `/superpowers:brainstorming-${"x".repeat(SLASH_COMMAND_NAME_MAX_LENGTH)}`,
        description: `At /home/example/.claude/skills/bs ${"😀".repeat(300)}`,
        argumentHint: `/home/example/file ${"h".repeat(SLASH_COMMAND_ARGUMENT_HINT_MAX_LENGTH)}`,
        aliases: [...Array(SLASH_COMMAND_MAX_ALIASES + 4).keys()].map((j) => `/alias-${String(j)}`),
        builtin: false,
      };
    }
    return { name: `cmd-${String(index)}`, description: `desc ${String(index)}` };
  });
}

it("normalizes leading slashes, truncates overlong fields safely, caps count, and scrubs home paths", () => {
  const stdoutText = [
    "non-json hook line",
    JSON.stringify({
      type: "control_response",
      response: { subtype: "success", request_id: "other-req", response: { commands: [] } },
    }),
    JSON.stringify({
      type: "control_response",
      response: { subtype: "success", request_id: "req-1", response: { commands: buildOverlongCommandsFixture() } },
    }),
  ].join("\n");

  const res = parseSlashCommandsControlResponse({
    stdoutText,
    requestId: "req-1",
    homeDir: "/home/example",
  });
  expect(res.ok).toBe(true);
  if (!res.ok) throw new Error("expected ok response");
  expect(res.commands).toHaveLength(SLASH_COMMANDS_MAX_COUNT);

  const first = res.commands[0];
  expect(first).toBeDefined();
  if (first === undefined) throw new Error("expected first command");
  expect(first.name.startsWith("/")).toBe(false);
  expect(first.name.length).toBe(SLASH_COMMAND_NAME_MAX_LENGTH);
  expect(first.description).toContain("~/.claude/skills/bs");
  expect(first.description).not.toContain("/home/example");
  expect(first.description.length).toBeLessThanOrEqual(SLASH_COMMAND_DESCRIPTION_MAX_LENGTH);
  expect(first.description.endsWith("…")).toBe(true);
  const beforeEllipsis = first.description.slice(0, -1);
  expect(Buffer.from(beforeEllipsis, "utf8").toString("utf8")).toBe(beforeEllipsis);
  expect(first.argumentHint).not.toContain("/home/example");
  expect(first.argumentHint?.length).toBe(SLASH_COMMAND_ARGUMENT_HINT_MAX_LENGTH);
  expect(first.aliases).toHaveLength(SLASH_COMMAND_MAX_ALIASES);
  expect(first.aliases[0]).toBe("alias-0");
  expect(first.builtin).toBe(false);

  const nullableFields = parseSlashCommandsControlResponse({
    stdoutText: JSON.stringify({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: "req-2",
        response: {
          commands: [
            { name: "help", description: null, argumentHint: null, aliases: null, builtin: null },
          ],
        },
      },
    }),
    requestId: "req-2",
  });
  expect(nullableFields).toEqual({
    ok: true,
    commands: [{ name: "help", description: "", argumentHint: null, aliases: [], builtin: false }],
  });
});

it("rejects error control_response, non-array commands, and missing control_response", () => {
  const errResp = parseSlashCommandsControlResponse({
    stdoutText: JSON.stringify({
      type: "control_response",
      response: { subtype: "error", request_id: "req-1" },
    }),
    requestId: "req-1",
  });
  expect(errResp).toEqual({
    ok: false,
    code: "SLASH_COMMANDS_UNAVAILABLE",
    reason: "unreadable_probe_output",
  });

  const badCommands = parseSlashCommandsControlResponse({
    stdoutText: JSON.stringify({
      type: "control_response",
      response: { subtype: "success", request_id: "req-1", response: { commands: "bad" } },
    }),
    requestId: "req-1",
  });
  expect(badCommands).toEqual({
    ok: false,
    code: "SLASH_COMMANDS_UNAVAILABLE",
    reason: "unreadable_probe_output",
  });
});

it("routes both local and remote calls through herdrClient.execOnMachine", async () => {
  const recorded: RemoteExecParams[] = [];
  const client = makeFakeClient((params) => {
    recorded.push(params);
    const inputLine = Buffer.from(params.inputBase64 ?? "", "base64").toString("utf8").trim();
    const parsed = parseJson(inputLine, z.object({ request_id: z.string() }));
    return Promise.resolve(
      fakeHcExecResult({
        stdout: `${JSON.stringify({
          type: "control_response",
          response: {
            subtype: "success",
            request_id: parsed.request_id,
            response: { commands: [{ name: "compact", description: "Compact", builtin: true }] },
          },
        })}\n`,
      }),
    );
  });

  const localRes = await probeClaudeSlashCommands({
    herdrClient: client,
    machineName: null,
    machineCode: "m1",
    cwd: "/work/local",
    timeoutSeconds: 10,
    logger: createNoopLogger(),
  });
  const remoteRes = await probeClaudeSlashCommands({
    herdrClient: client,
    machineName: "box2",
    machineCode: "m2",
    cwd: "/work/remote",
    timeoutSeconds: 12,
    logger: createNoopLogger(),
  });

  expect(localRes.ok).toBe(true);
  expect(remoteRes.ok).toBe(true);
  expect(recorded).toHaveLength(2);
  expect(recorded[0]).toMatchObject({
    machineName: "m1",
    onLocalCore: true,
    dedicated: true,
    machineCode: "m1",
    argv: ["claude", ...CLAUDE_SLASH_COMMANDS_PROBE_ARGS],
    cwd: "/work/local",
    timeoutSeconds: 10,
  });
  expect(recorded[1]).toMatchObject({
    machineName: "box2",
    dedicated: true,
    machineCode: "m2",
    argv: ["claude", ...CLAUDE_SLASH_COMMANDS_PROBE_ARGS],
    cwd: "/work/remote",
    timeoutSeconds: 12,
  });
});

it("maps spawn_failed and unreachable RPC errors", async () => {
  const logger = createNoopLogger();
  const spawnFailed = await probeClaudeSlashCommands({
    herdrClient: makeFakeClient(() =>
      Promise.reject(new HerdrRpcError(-32000, "spawn failed", { kind: "spawn_failed" })),
    ),
    machineName: null,
    machineCode: "m1",
    cwd: "/work",
    timeoutSeconds: 5,
    logger,
  });
  expect(spawnFailed).toEqual({
    ok: false,
    code: "SLASH_COMMANDS_UNAVAILABLE",
    reason: "claude_not_found",
  });

  const unreachable = await probeClaudeSlashCommands({
    herdrClient: makeFakeClient(() =>
      Promise.reject(new HerdrRpcError(-32000, "unreachable", { kind: "unreachable" })),
    ),
    machineName: "box2",
    machineCode: "m2",
    cwd: "/work",
    timeoutSeconds: 5,
    logger,
  });
  expect(unreachable).toEqual({
    ok: false,
    code: "MACHINE_UNREACHABLE",
    machineCode: "m2",
  });
});

it("maps timed_out and nonzero exit codes", async () => {
  const logger = createNoopLogger();
  const timedOut = await probeClaudeSlashCommands({
    herdrClient: makeFakeClient(() =>
      Promise.resolve(fakeHcExecResult({ code: null, timedOut: true })),
    ),
    machineName: null,
    machineCode: "m1",
    cwd: "/work",
    timeoutSeconds: 1,
    logger,
  });
  expect(timedOut).toEqual({
    ok: false,
    code: "SLASH_COMMANDS_UNAVAILABLE",
    reason: "probe_timed_out",
  });

  const nonzero = await probeClaudeSlashCommands({
    herdrClient: makeFakeClient(() => Promise.resolve(fakeHcExecResult({ code: 2 }))),
    machineName: null,
    machineCode: "m1",
    cwd: "/work",
    timeoutSeconds: 5,
    logger,
  });
  expect(nonzero).toEqual({
    ok: false,
    code: "SLASH_COMMANDS_UNAVAILABLE",
    reason: "probe_exited_nonzero",
  });
});
