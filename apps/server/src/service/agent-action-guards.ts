import {
  AllowedImageMimeTypeSchema,
  LOCAL_MACHINE_CODE,
  isAgentStatusSendable,
  type AgentId,
  type AgentStatus,
  type AllowedImageMimeType,
  type ImageAttachmentId,
  type InterruptOutcome,
  type MachineCode,
  type SendableAgentStatus,
  type WaitingKind,
} from "@orca-board/contract";
import type { LocalProcessStatus } from "../adapters/process-tree.ts";
import type { RemoteProcessInspector } from "../adapters/remote-process-check.ts";
import { extractHerdrRpcErrorKind } from "../adapters/herdr-actions.ts";
import { isInteractiveBareShell } from "./agent-recognition.ts";
import type { AgentRuntimeTarget } from "./board-service.ts";
import type { PreSendWatermark } from "./conversation-service.ts";

const RETRY_NOT_READY_MS = 1000;

export type AgentActionError =
  | { readonly ok: false; readonly code: "AGENT_NOT_FOUND"; readonly agentId: AgentId }
  | {
      readonly ok: false;
      readonly code: "AGENT_STATUS_NOT_SENDABLE";
      readonly agentId: AgentId;
      readonly currentStatus: AgentStatus;
      readonly expectedStatus?: AgentStatus;
      readonly waitingKind?: WaitingKind;
    }
  | { readonly ok: false; readonly code: "AGENT_NOT_RUNNING"; readonly agentId: AgentId; readonly currentStatus: AgentStatus }
  | { readonly ok: false; readonly code: "TERMINAL_NOT_READY"; readonly agentId: AgentId; readonly retryAfterMs: number }
  | { readonly ok: false; readonly code: "IMAGE_ATTACHMENT_NOT_FOUND"; readonly imageId: ImageAttachmentId }
  | { readonly ok: false; readonly code: "IMAGE_TOO_LARGE"; readonly maxBytes: number }
  | { readonly ok: false; readonly code: "UNSUPPORTED_IMAGE_TYPE"; readonly mimeType?: string }
  | { readonly ok: false; readonly code: "MACHINE_UNREACHABLE"; readonly machineCode: MachineCode };

function buildNotSendableError(
  runtime: AgentRuntimeTarget,
  expectedStatus?: SendableAgentStatus,
): AgentActionError {
  const currentStatus = runtime.summary.status;
  return {
    ok: false,
    code: "AGENT_STATUS_NOT_SENDABLE",
    agentId: runtime.summary.id,
    currentStatus,
    ...(expectedStatus !== undefined ? { expectedStatus } : {}),
    ...(currentStatus === "waiting" ? { waitingKind: runtime.summary.waitingKind } : {}),
  };
}

export function checkSendableRuntime(
  runtime: AgentRuntimeTarget,
  expectedStatus?: SendableAgentStatus,
): AgentActionError | null {
  if (
    runtime.summary.machineCode !== LOCAL_MACHINE_CODE &&
    !runtime.machineInfo.machineConnected
  ) {
    return { ok: false, code: "MACHINE_UNREACHABLE", machineCode: runtime.summary.machineCode };
  }
  if (runtime.hcAddress === null || runtime.terminal === null || runtime.terminal.state !== "live") {
    return buildNotSendableError(runtime, expectedStatus);
  }
  if (
    runtime.terminal.foreground !== null &&
    runtime.terminal.foreground !== undefined &&
    isInteractiveBareShell(runtime.terminal.foreground.name, runtime.terminal.foreground.argv)
  ) {
    return buildNotSendableError(runtime, expectedStatus);
  }
  if (runtime.terminal.status === null || runtime.terminal.status === undefined) {
    return buildNotSendableError(runtime, expectedStatus);
  }
  const herdrState = runtime.terminal.status.state;
  if (herdrState === "blocked" || herdrState === "error") {
    return buildNotSendableError(runtime, expectedStatus);
  }
  if (!isAgentStatusSendable(runtime.summary.status)) {
    return buildNotSendableError(runtime, expectedStatus);
  }
  if (expectedStatus !== undefined && runtime.summary.status !== expectedStatus) {
    return buildNotSendableError(runtime, expectedStatus);
  }
  return null;
}

function isProcessStatusNotSendable(
  info: LocalProcessStatus,
  checkBareShell: boolean,
): boolean {
  if (!info.alive) return true;
  return checkBareShell && info.comm !== null && isInteractiveBareShell(info.comm, info.argv);
}

export async function verifyLiveAgentProcessBeforeSend(params: {
  readonly runtime: AgentRuntimeTarget;
  readonly watermark: PreSendWatermark;
  readonly expectedStatus: SendableAgentStatus;
  readonly inspectLocal: (pid: number) => Promise<LocalProcessStatus>;
  readonly inspectRemote: RemoteProcessInspector;
}): Promise<AgentActionError | null> {
  const { runtime, watermark, expectedStatus } = params;
  if (watermark.liveSessionVanished || watermark.remoteForegroundDead) {
    return buildNotSendableError(runtime, expectedStatus);
  }
  const fgPid = runtime.terminal?.foreground?.pid;
  const rootPid = runtime.terminal?.pid;
  const targetPid = fgPid !== undefined && fgPid > 0 ? fgPid : rootPid ?? null;
  const checkBareShell = fgPid !== undefined && fgPid > 0;

  if (runtime.summary.machineCode === LOCAL_MACHINE_CODE) {
    if (targetPid === null || targetPid <= 0) return null;
    const info = await params.inspectLocal(targetPid);
    return isProcessStatusNotSendable(info, checkBareShell)
      ? buildNotSendableError(runtime, expectedStatus)
      : null;
  }

  if (runtime.machineInfo.hcMachineName === null) {
    return { ok: false, code: "MACHINE_UNREACHABLE", machineCode: runtime.summary.machineCode };
  }
  if (targetPid === null || targetPid <= 0) {
    return runtime.terminal?.status?.state === "done"
      ? buildNotSendableError(runtime, expectedStatus)
      : null;
  }
  const remoteRes = await params.inspectRemote({
    machineName: runtime.machineInfo.hcMachineName,
    machineCode: runtime.summary.machineCode,
    pid: targetPid,
  });
  if (remoteRes.kind === "unreachable") {
    return { ok: false, code: "MACHINE_UNREACHABLE", machineCode: runtime.summary.machineCode };
  }
  return isProcessStatusNotSendable(remoteRes.status, checkBareShell)
    ? buildNotSendableError(runtime, expectedStatus)
    : null;
}

export function parseAllowedImageMime(mime: string): AllowedImageMimeType | null {
  const parsed = AllowedImageMimeTypeSchema.safeParse(mime);
  return parsed.success ? parsed.data : null;
}

export function mapInterruptOutcome(herdrOutcome: string): InterruptOutcome {
  return herdrOutcome === "still_working" ? "timed_out" : "interrupted";
}

export function composeMessagePayload(text: string, imagePaths: readonly string[]): string {
  if (imagePaths.length === 0) return text;
  if (text.trim().length === 0) return imagePaths.join("\n");
  return `${text}\n\n${imagePaths.join("\n")}`;
}

export function mapPutOrSendRpcError(
  err: unknown,
  runtime: AgentRuntimeTarget,
  freshRuntime: AgentRuntimeTarget | null,
  expectedStatus?: SendableAgentStatus,
): AgentActionError {
  const kind = extractHerdrRpcErrorKind(err);
  if (kind === "unavailable") {
    return {
      ok: false,
      code: "TERMINAL_NOT_READY",
      agentId: runtime.summary.id,
      retryAfterMs: RETRY_NOT_READY_MS,
    };
  }
  if (kind === "blocked" || kind === "status_mismatch" || kind === "finished") {
    return buildNotSendableError(freshRuntime ?? runtime, expectedStatus);
  }
  if (kind === "not_found") {
    return { ok: false, code: "AGENT_NOT_FOUND", agentId: runtime.summary.id };
  }
  return { ok: false, code: "MACHINE_UNREACHABLE", machineCode: runtime.summary.machineCode };
}
