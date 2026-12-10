import type { AgentSummary, PendingQuestion } from "@orca-board/contract";
import { restoredDisplayParts } from "./agent-display-name.ts";

export interface QuestionAgentNameFields {
  readonly agentName: string | null;
  readonly agentDefaultFolderName: string | null;
}

/** Name fields of a question, from a live agent: the same parts the left column gets. */
export function questionAgentNameFields(
  summary: Pick<AgentSummary, "name" | "defaultFolderName">,
): QuestionAgentNameFields {
  return { agentName: summary.name, agentDefaultFolderName: summary.defaultFolderName ?? null };
}

export function questionAgentNameOf(
  summary: Pick<AgentSummary, "name" | "defaultFolderName"> | undefined,
): QuestionAgentNameFields | null {
  return summary === undefined ? null : questionAgentNameFields(summary);
}

/** Name fields of a question whose agent is gone: from the stored record. */
export function questionAgentNameOfRecord(
  record: { readonly lastName: string | null; readonly lastProjectName: string | null } | null,
): QuestionAgentNameFields | null {
  if (record === null) return null;
  const parts = restoredDisplayParts(record);
  return { agentName: parts.name, agentDefaultFolderName: parts.defaultFolderName };
}

/** Spreads the optional folder field only when set, so the question stays a plain object. */
export function questionAgentNameProps(
  fields: QuestionAgentNameFields,
): Pick<PendingQuestion, "agentName"> & { readonly agentDefaultFolderName?: string } {
  return {
    agentName: fields.agentName,
    ...(fields.agentDefaultFolderName !== null ? { agentDefaultFolderName: fields.agentDefaultFolderName } : {}),
  };
}
