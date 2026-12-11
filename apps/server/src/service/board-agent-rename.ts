import {
  LOCAL_MACHINE_CODE,
  MAX_AGENT_NAME_LENGTH,
  type AgentId,
  type AgentSummary,
} from "@orca-board/contract";
import { extractHerdrRpcErrorKind } from "../adapters/herdr-actions.ts";
import type { HerdrTerminal } from "../adapters/herdr-types.ts";
import type { BoardRuntimeState } from "./board-agent-publishing.ts";
import { ORCA_NAME_LABEL } from "./board-helpers.ts";
import { applyFactEventToBoard } from "./board-snapshot-apply.ts";
import type { AgentRuntimeTarget, RenameAgentResult } from "./board-terminal-screen.ts";
import { HerdrLabelWriterUnavailableError } from "./name-label-writer.ts";

export interface ExecuteRenameAgentParams {
  readonly state: BoardRuntimeState;
  readonly runtime: AgentRuntimeTarget | null;
  readonly agentId: AgentId;
  readonly rawName: string;
  readonly enqueueWork: <T>(work: () => Promise<T>) => Promise<T>;
}

function mapRenameWriteError(
  agentId: AgentId,
  machineCode: AgentRuntimeTarget["summary"]["machineCode"],
  err: unknown,
): Exclude<RenameAgentResult, { readonly ok: true }> {
  const kind = extractHerdrRpcErrorKind(err);
  if (kind === "not_found") {
    return { ok: false, code: "AGENT_NOT_FOUND", agentId };
  }
  if (kind === "invalid_params") {
    return { ok: false, code: "INVALID_INPUT", field: "name" };
  }
  if (kind === "unavailable" || kind === "machine_unknown") {
    return { ok: false, code: "MACHINE_UNREACHABLE", machineCode };
  }
  if (err instanceof HerdrLabelWriterUnavailableError) {
    return { ok: false, code: "BACKEND_UNAVAILABLE" };
  }
  return machineCode !== LOCAL_MACHINE_CODE
    ? { ok: false, code: "MACHINE_UNREACHABLE", machineCode }
    : { ok: false, code: "BACKEND_UNAVAILABLE" };
}

/**
 * Folds only the written `orca.name` into the entry the board holds now, through the same
 * path as a `labels` event: a status, turn or finish that arrived while the write was in
 * flight is kept, and a terminal that has since gone is not brought back.
 */
async function mergeWrittenNameIntoBoard(
  state: BoardRuntimeState,
  agentId: AgentId,
  hcAddress: string,
  written: HerdrTerminal,
): Promise<AgentSummary | undefined> {
  const current = state.terminalsByAddress.get(hcAddress);
  if (current === undefined) return undefined;
  const writtenName = written.labels[ORCA_NAME_LABEL];
  const labels: Record<string, string> = Object.fromEntries(
    Object.entries(current.labels).filter(([key]) => key !== ORCA_NAME_LABEL),
  );
  if (writtenName !== undefined && writtenName.length > 0) {
    labels[ORCA_NAME_LABEL] = writtenName;
  }
  await applyFactEventToBoard(state, { seq: 0, type: "labels", terminal: hcAddress, data: { labels } });
  return state.publishedByAgentId.get(agentId)?.summary;
}

export async function executeRenameAgent(
  params: ExecuteRenameAgentParams,
): Promise<RenameAgentResult> {
  const { state, runtime, agentId, rawName, enqueueWork } = params;
  if (runtime === null) {
    return { ok: false, code: "AGENT_NOT_FOUND", agentId };
  }
  if (runtime.summary.machineCode !== LOCAL_MACHINE_CODE && !runtime.machineInfo.machineConnected) {
    return { ok: false, code: "MACHINE_UNREACHABLE", machineCode: runtime.summary.machineCode };
  }
  if (runtime.hcAddress === null) {
    return { ok: false, code: "AGENT_NOT_FOUND", agentId };
  }
  if (!state.options.herdrClient.isConnected() || state.options.herdrClient.setTerminalLabels === undefined) {
    return { ok: false, code: "BACKEND_UNAVAILABLE" };
  }
  const hcAddress = runtime.hcAddress;
  const normalizedName = rawName.trim().slice(0, MAX_AGENT_NAME_LENGTH);
  let updatedTerminal: HerdrTerminal;
  try {
    updatedTerminal = await state.nameLabelWriter.writeName(hcAddress, normalizedName);
  } catch (err: unknown) {
    return mapRenameWriteError(agentId, runtime.summary.machineCode, err);
  }
  const reconciledSummary: AgentSummary | undefined = await enqueueWork(() =>
    mergeWrittenNameIntoBoard(state, agentId, hcAddress, updatedTerminal),
  );
  if (reconciledSummary === undefined) {
    return { ok: false, code: "AGENT_NOT_FOUND", agentId };
  }
  state.options.logger.operation("agent_renamed", {
    agentId,
    cleared: normalizedName.length === 0,
  });
  return { ok: true, output: { agent: reconciledSummary } };
}
