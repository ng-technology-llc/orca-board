import { expect, it } from "vitest";
import {
  SLASH_COMMANDS_CONTRACT_VERSION,
  SLASH_COMMANDS_MAX_COUNT,
  SLASH_COMMAND_ARGUMENT_HINT_MAX_LENGTH,
  SLASH_COMMAND_DESCRIPTION_MAX_LENGTH,
  SLASH_COMMAND_MAX_ALIASES,
  SLASH_COMMAND_NAME_MAX_LENGTH,
  ListAgentSlashCommandsInputSchema,
  ListAgentSlashCommandsOutputSchema,
  SlashCommandSchema,
  listAgentSlashCommandsProcedure,
  listContractProcedures,
  slashCommandsContract,
  validateContractMetadata,
} from "../index.ts";

const VALID_COMMAND = {
  name: "superpowers:brainstorming",
  description: "Explore an idea",
  argumentHint: "[idea]",
  aliases: ["bs"],
  builtin: false,
} as const;

it("registers owner-only access and exposeToAiCli=false on slashCommandsContract with expected errors", () => {
  expect(listContractProcedures(slashCommandsContract).map((e) => e.keyPath)).toEqual([
    "agents.listSlashCommands",
  ]);
  expect(validateContractMetadata(slashCommandsContract)).toEqual([]);
  expect(SLASH_COMMANDS_CONTRACT_VERSION).toMatch(/^v1-[0-9a-f]{16}$/u);
  expect(listAgentSlashCommandsProcedure["~orpc"].meta).toEqual({
    access: { auth: "bearer", allowedIdentities: ["owner"] },
    cli: { exposeToAiCli: false },
  });
  expect(listAgentSlashCommandsProcedure["~orpc"].route).toMatchObject({
    method: "GET",
    path: "/agents/{agentId}/slash-commands",
  });
  const errorKeys = Object.keys(listAgentSlashCommandsProcedure["~orpc"].errorMap);
  expect(errorKeys).toEqual(
    expect.arrayContaining([
      "AGENT_NOT_FOUND",
      "MACHINE_UNREACHABLE",
      "SLASH_COMMANDS_UNAVAILABLE",
    ]),
  );
});

it("enforces field length and alias bounds on input and command entries", () => {
  expect(
    ListAgentSlashCommandsInputSchema.safeParse({ agentId: "m1:t1", refresh: true }).success,
  ).toBe(true);
  expect(
    ListAgentSlashCommandsInputSchema.safeParse({ agentId: "m1:t1", extra: 1 }).success,
  ).toBe(false);
  expect(SlashCommandSchema.safeParse(VALID_COMMAND).success).toBe(true);
  expect(
    SlashCommandSchema.safeParse({
      ...VALID_COMMAND,
      name: "a".repeat(SLASH_COMMAND_NAME_MAX_LENGTH + 1),
    }).success,
  ).toBe(false);
  expect(
    SlashCommandSchema.safeParse({
      ...VALID_COMMAND,
      description: "d".repeat(SLASH_COMMAND_DESCRIPTION_MAX_LENGTH + 1),
    }).success,
  ).toBe(false);
  expect(
    SlashCommandSchema.safeParse({
      ...VALID_COMMAND,
      argumentHint: "h".repeat(SLASH_COMMAND_ARGUMENT_HINT_MAX_LENGTH + 1),
    }).success,
  ).toBe(false);
  const tooManyAliases = [...Array(SLASH_COMMAND_MAX_ALIASES + 1).keys()].map((i) => `a${String(i)}`);
  expect(
    SlashCommandSchema.safeParse({ ...VALID_COMMAND, aliases: tooManyAliases }).success,
  ).toBe(false);
});

it("caps total commands array length in ListAgentSlashCommandsOutputSchema", () => {
  const tooMany = [...Array(SLASH_COMMANDS_MAX_COUNT + 1).keys()].map((i) => ({
    ...VALID_COMMAND,
    name: `cmd-${String(i)}`,
  }));
  expect(
    ListAgentSlashCommandsOutputSchema.safeParse({
      supported: true,
      commands: tooMany,
      fetchedAt: "2026-12-10T10:00:00.000Z",
    }).success,
  ).toBe(false);
});
