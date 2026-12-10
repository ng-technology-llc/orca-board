import { expect, it } from "vitest";
import { validateContractMetadata } from "../api-definition/procedure-validate.ts";
import { MAX_AGENT_NAME_LENGTH } from "../shared/identifiers.ts";
import {
  RenameAgentInputSchema,
  renameAgentProcedure,
} from "./rename.ts";

it("validates renameAgentProcedure contract metadata", () => {
  expect(
    validateContractMetadata({
      agents: { rename: renameAgentProcedure },
    }),
  ).toEqual([]);
});

it("enforces MAX_AGENT_NAME_LENGTH and rejects control or line-break characters", () => {
  expect(
    RenameAgentInputSchema.safeParse({
      agentId: "m1:t1",
      name: "a".repeat(MAX_AGENT_NAME_LENGTH),
    }).success,
  ).toBe(true);
  expect(
    RenameAgentInputSchema.safeParse({
      agentId: "m1:t1",
      name: "   ",
    }).success,
  ).toBe(true);
  expect(
    RenameAgentInputSchema.safeParse({
      agentId: "m1:t1",
      name: "a".repeat(MAX_AGENT_NAME_LENGTH + 1),
    }).success,
  ).toBe(false);
  expect(
    RenameAgentInputSchema.safeParse({
      agentId: "m1:t1",
      name: "line1\nline2",
    }).success,
  ).toBe(false);
});
