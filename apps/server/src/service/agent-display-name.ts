import type { AgentSummary, TerminalId } from "@orca-board/contract";
import { normalizeNonAddressName, type AgentDisplayParts } from "./status-calculator.ts";

/**
 * What survives a restart: the typed name, the Herdr-tab name, or a terminal name that
 * is not an address. The default (folder) tier is recomputed by `restoredDisplayParts`, so it is stored as null, not as made-up wording.
 */
export function persistedDisplayName(parts: AgentDisplayParts): string | null {
  return parts.defaultFolderName === null ? parts.name : null;
}

/**
 * Display parts for an agent restored from its stored record, on the same tiers as
 * `resolveAgentDisplayParts`: a stored typed, tab or non-address terminal name, else the
 * folder tier (the last known project name stands in for the folder, since the terminal
 * is gone). Older databases stored addresses such as `t13p` as names, so the stored name
 * is filtered again; a restart cannot tell those from a typed name of the same shape.
 */
export function restoredDisplayParts(record: {
  readonly terminalId: TerminalId;
  readonly lastName: string | null;
  readonly lastProjectName: string | null;
}): AgentDisplayParts {
  // A terminal id is `<machine code>:<address on that machine>`.
  const localAddress = record.terminalId.slice(record.terminalId.indexOf(":") + 1);
  const storedName = normalizeNonAddressName(record.lastName, localAddress);
  if (storedName !== null) {
    return { name: storedName, customName: null, defaultFolderName: null };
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
