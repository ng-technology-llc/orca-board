import type { AgentSummary } from "@orca-board/contract";
import type { AgentDisplayParts } from "./status-calculator.ts";

/**
 * What survives a restart: the typed or Herdr-tab name. The default (folder) tier is
 * recomputed by `restoredDisplayParts`, so it is stored as null, not as made-up wording.
 */
export function persistedDisplayName(parts: AgentDisplayParts): string | null {
  return parts.defaultFolderName === null ? parts.name : null;
}

/**
 * Display parts for an agent restored from its stored record, on the same tiers as
 * `resolveAgentDisplayParts`: a stored typed/tab name, else the folder tier (the last
 * known project name stands in for the folder, since the terminal is gone).
 */
export function restoredDisplayParts(record: {
  readonly lastName: string | null;
  readonly lastProjectName: string | null;
}): AgentDisplayParts {
  if (record.lastName !== null) {
    return { name: record.lastName, customName: null, defaultFolderName: null };
  }
  const folderName = record.lastProjectName ?? "/";
  return { name: folderName, customName: null, defaultFolderName: folderName };
}

export function displayNameFields(
  parts: AgentDisplayParts,
): Pick<AgentSummary, "name" | "customName" | "defaultFolderName"> {
  return {
    name: parts.name,
    ...(parts.customName !== null ? { customName: parts.customName } : {}),
    ...(parts.defaultFolderName !== null ? { defaultFolderName: parts.defaultFolderName } : {}),
  };
}
