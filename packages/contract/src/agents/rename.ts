import { z } from "zod";
import { AGENT_NOT_FOUND_ERROR } from "../api-definition/errors.ts";
import { defineProcedure } from "../api-definition/procedure.ts";
import { MACHINE_UNREACHABLE_ERROR } from "../conversation/conversation-errors.ts";
import { AgentIdSchema, MAX_AGENT_NAME_LENGTH } from "../shared/identifiers.ts";
import { AgentSummarySchema } from "./schemas.ts";

export const RenameAgentInputSchema = z
  .strictObject({
    agentId: AgentIdSchema,
    name: z.string().max(MAX_AGENT_NAME_LENGTH),
  })
  .superRefine((input, ctx) => {
    if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(input.name)) {
      ctx.addIssue({
        code: "custom",
        path: ["name"],
        message: "agent name must not contain control or line-break characters",
      });
    }
  });
export type RenameAgentInput = z.infer<typeof RenameAgentInputSchema>;

export const RenameAgentOutputSchema = z.strictObject({
  agent: AgentSummarySchema,
});
export type RenameAgentOutput = z.infer<typeof RenameAgentOutputSchema>;

export const renameAgentProcedure = defineProcedure({
  method: "POST",
  path: "/agents/{agentId}/rename",
  summary: "Rename an agent conversation via its orca.name terminal label",
  description:
    "Owner-only endpoint that writes or clears (when trimmed name is empty) the orca.name label on the agent's underlying herdr-core terminal, reconciles the board state immediately, and returns the updated AgentSummary. Preserves the displayed name and returns an explicit error when herdr-core rejects the write or a remote machine is unreachable.",
  tags: ["agents"],
  access: {
    auth: "bearer",
    allowedIdentities: ["owner"],
  },
  cli: { exposeToAiCli: false },
})
  .errors({
    ...AGENT_NOT_FOUND_ERROR,
    ...MACHINE_UNREACHABLE_ERROR,
  })
  .input(RenameAgentInputSchema)
  .output(RenameAgentOutputSchema);
