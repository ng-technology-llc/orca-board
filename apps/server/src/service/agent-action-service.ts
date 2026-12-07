import { randomBytes } from "node:crypto";
import {
  LOCAL_MACHINE_CODE,
  MAX_IMAGE_UPLOAD_BYTES,
  OutboundMessageIdSchema,
  type InterruptAgentInput,
  type InterruptAgentOutput,
  type SendAgentMessageInput,
  type SendAgentMessageOutput,
  type UploadAgentImageInput,
  type UploadAgentImageOutput,
} from "@orca-board/contract";
import { extractHerdrRpcErrorKind } from "../adapters/herdr-actions.ts";
import type { HerdrClientPort } from "../adapters/herdr-types.ts";
import type { ServerLogger } from "../adapters/logger.ts";
import { inspectLocalProcess, type LocalProcessStatus } from "../adapters/process-tree.ts";
import { PerMachineSerialQueue } from "../adapters/remote-file-slice-reader.ts";
import { createRemoteProcessInspector, type RemoteProcessInspector } from "../adapters/remote-process-check.ts";
import {
  checkSendableRuntime,
  composeMessagePayload,
  mapInterruptOutcome,
  mapPutOrSendRpcError,
  parseAllowedImageMime,
  verifyLiveAgentProcessBeforeSend,
  type AgentActionError,
} from "./agent-action-guards.ts";
import type { BoardService } from "./board-service.ts";
import type { ConversationService } from "./conversation-service.ts";
import { StagedImageStore, extensionForImageMime } from "./staged-image-store.ts";

export type { AgentActionError };

const DEFAULT_CLEANUP_INTERVAL_MS = 5 * 60_000;

type UploadImageResult =
  | { readonly ok: true; readonly output: UploadAgentImageOutput }
  | AgentActionError;

type SendMessageResult =
  | { readonly ok: true; readonly output: SendAgentMessageOutput }
  | AgentActionError;

type InterruptAgentResult =
  | { readonly ok: true; readonly output: InterruptAgentOutput }
  | AgentActionError;

export interface AgentActionServiceOptions {
  readonly boardService: BoardService;
  readonly conversationService: ConversationService;
  readonly herdrClient: HerdrClientPort;
  readonly logger: ServerLogger;
  readonly unusedImageTtlMs?: number;
  readonly usedImageTtlMs?: number;
  readonly cleanupIntervalMs?: number;
  readonly removeLocalFile?: (filePath: string) => Promise<void>;
  readonly inspectLocalProcess?: (pid: number) => Promise<LocalProcessStatus>;
  readonly inspectRemoteProcess?: RemoteProcessInspector;
  readonly remoteQueue?: PerMachineSerialQueue;
  readonly remoteExecTimeoutSeconds?: number;
  readonly now?: () => Date;
}

export interface AgentActionService {
  uploadImage(input: UploadAgentImageInput): Promise<UploadImageResult>;
  sendMessage(input: SendAgentMessageInput): Promise<SendMessageResult>;
  interruptAgent(input: InterruptAgentInput): Promise<InterruptAgentResult>;
  cleanupExpiredImagesOnce(): Promise<number>;
  close(): void;
}

class AgentActionServiceImpl implements AgentActionService {
  private readonly options: AgentActionServiceOptions;
  private readonly now: () => Date;
  private readonly images: StagedImageStore;
  private readonly remoteInspector: RemoteProcessInspector;
  private readonly unsubscribeLifecycle: () => void;
  private cleanupTimer: NodeJS.Timeout | null = null;

  constructor(options: AgentActionServiceOptions) {
    this.options = options;
    this.now = options.now ?? (() => new Date());
    this.images = new StagedImageStore({
      herdrClient: options.herdrClient,
      logger: options.logger,
      ...(options.unusedImageTtlMs !== undefined ? { unusedTtlMs: options.unusedImageTtlMs } : {}),
      ...(options.usedImageTtlMs !== undefined ? { usedTtlMs: options.usedImageTtlMs } : {}),
      ...(options.removeLocalFile !== undefined ? { removeLocalFile: options.removeLocalFile } : {}),
      now: this.now,
    });
    this.remoteInspector =
      options.inspectRemoteProcess ??
      createRemoteProcessInspector({
        herdrClient: options.herdrClient,
        remoteQueue: options.remoteQueue ?? new PerMachineSerialQueue(),
        timeoutSeconds: options.remoteExecTimeoutSeconds ?? 5,
      });
    this.unsubscribeLifecycle = options.boardService.onAgentLifecycleChange((ev) => {
      if (ev.kind === "removed") {
        void this.images.cleanupForAgent(ev.agentId).catch((err: unknown) => {
          this.options.logger.debug("agent_removed_image_cleanup_failed", { agentId: ev.agentId, error: err });
        });
      }
    });
    const intervalMs = options.cleanupIntervalMs ?? DEFAULT_CLEANUP_INTERVAL_MS;
    if (intervalMs > 0) {
      this.cleanupTimer = setInterval(() => {
        void this.images.cleanupExpiredOnce().catch((err: unknown) => {
          this.options.logger.debug("periodic_image_cleanup_failed", { error: err });
        });
      }, intervalMs);
      this.cleanupTimer.unref();
    }
  }

  async uploadImage(input: UploadAgentImageInput): Promise<UploadImageResult> {
    const runtime = this.options.boardService.getAgentRuntime(input.agentId);
    if (runtime === null) return { ok: false, code: "AGENT_NOT_FOUND", agentId: input.agentId };
    const blocked = checkSendableRuntime(runtime, input.expectedStatus);
    if (blocked !== null) return blocked;
    if (input.file.size > MAX_IMAGE_UPLOAD_BYTES) {
      return { ok: false, code: "IMAGE_TOO_LARGE", maxBytes: MAX_IMAGE_UPLOAD_BYTES };
    }
    const mimeType = parseAllowedImageMime(input.file.type);
    if (mimeType === null) {
      return {
        ok: false,
        code: "UNSUPPORTED_IMAGE_TYPE",
        ...(input.file.type.length > 0 ? { mimeType: input.file.type.slice(0, 120) } : {}),
      };
    }
    if (runtime.hcAddress === null || this.options.herdrClient.putTerminalFile === undefined) {
      return { ok: false, code: "MACHINE_UNREACHABLE", machineCode: runtime.summary.machineCode };
    }
    const bytes = Buffer.from(await input.file.arrayBuffer());
    if (bytes.length > MAX_IMAGE_UPLOAD_BYTES) {
      return { ok: false, code: "IMAGE_TOO_LARGE", maxBytes: MAX_IMAGE_UPLOAD_BYTES };
    }
    const fileName = `orca-${randomBytes(8).toString("hex")}.${extensionForImageMime(mimeType)}`;
    let putRes;
    try {
      putRes = await this.options.herdrClient.putTerminalFile({
        terminal: runtime.hcAddress,
        name: fileName,
        dataBase64: bytes.toString("base64"),
      });
    } catch (err: unknown) {
      return mapPutOrSendRpcError(
        err,
        runtime,
        this.options.boardService.getAgentRuntime(input.agentId),
        input.expectedStatus,
      );
    }
    const staged = this.images.register({
      agentId: input.agentId,
      machineCode: runtime.summary.machineCode,
      hcMachineName: runtime.machineInfo.hcMachineName,
      remotePath: putRes.path,
      mimeType,
      sizeBytes: bytes.length,
    });
    return {
      ok: true,
      output: {
        imageId: staged.imageId,
        agentId: input.agentId,
        mimeType: staged.mimeType,
        sizeBytes: staged.sizeBytes,
        expiresAt: new Date(staged.expiresAtMs).toISOString(),
      },
    };
  }

  async sendMessage(input: SendAgentMessageInput): Promise<SendMessageResult> {
    const runtime = this.options.boardService.getAgentRuntime(input.agentId);
    if (runtime === null) return { ok: false, code: "AGENT_NOT_FOUND", agentId: input.agentId };
    const blocked = checkSendableRuntime(runtime, input.expectedStatus);
    if (blocked !== null) return blocked;
    const imageIds = input.imageIds ?? [];
    const resolvedImages = this.images.resolveForSend(input.agentId, imageIds);
    if (!resolvedImages.ok) {
      return { ok: false, code: "IMAGE_ATTACHMENT_NOT_FOUND", imageId: resolvedImages.missingImageId };
    }
    if (this.options.herdrClient.sendToTerminal === undefined) {
      return { ok: false, code: "MACHINE_UNREACHABLE", machineCode: runtime.summary.machineCode };
    }
    const watermark = await this.options.conversationService.capturePreSendWatermark(input.agentId);
    const fresh = this.options.boardService.getAgentRuntime(input.agentId);
    if (fresh === null) return { ok: false, code: "AGENT_NOT_FOUND", agentId: input.agentId };
    const rechecked = checkSendableRuntime(fresh, input.expectedStatus);
    if (rechecked !== null) return rechecked;
    const liveBlocked = await verifyLiveAgentProcessBeforeSend({
      runtime: fresh,
      watermark,
      expectedStatus: input.expectedStatus,
      inspectLocal: this.options.inspectLocalProcess ?? inspectLocalProcess,
      inspectRemote: this.remoteInspector,
    });
    if (liveBlocked !== null) return liveBlocked;
    if (fresh.hcAddress === null) {
      return { ok: false, code: "MACHINE_UNREACHABLE", machineCode: fresh.summary.machineCode };
    }
    const herdrState = fresh.terminal?.status?.state;
    const ifStatus = herdrState === "working" ? "working" : herdrState === "idle" ? "idle" : undefined;
    const imagePaths = resolvedImages.records.map((r) => r.remotePath);
    const messageId = OutboundMessageIdSchema.parse(`msg:${randomBytes(12).toString("hex")}`);
    this.options.conversationService.registerPendingOutboundMessage({
      agentId: input.agentId, messageId, text: input.text, stagedImagePaths: imagePaths,
      preSendSessionId: watermark.sessionId, preSendByteOffset: watermark.byteOffset,
    });
    let sendRes;
    try {
      sendRes = await this.options.herdrClient.sendToTerminal({
        terminal: fresh.hcAddress,
        text: composeMessagePayload(input.text, imagePaths),
        ...(ifStatus !== undefined ? { ifStatus } : {}),
      });
    } catch (err: unknown) {
      this.options.conversationService.untrackOutboundMessage(input.agentId, messageId);
      return mapPutOrSendRpcError(err, fresh, this.options.boardService.getAgentRuntime(input.agentId), input.expectedStatus);
    }
    this.images.markUsed(imageIds);
    const deliveryState = sendRes.started === false ? "queued" : "delivered";
    this.options.conversationService.nudgeAfterSend(input.agentId, watermark.sessionId);
    this.options.logger.operation("agent_message_sent", { agentId: input.agentId, messageId, deliveryState, imageCount: imageIds.length });
    return {
      ok: true,
      output: { messageId, agentId: input.agentId, deliveryState, sentAt: this.now().toISOString(), imageCount: imageIds.length },
    };
  }

  async interruptAgent(input: InterruptAgentInput): Promise<InterruptAgentResult> {
    const runtime = this.options.boardService.getAgentRuntime(input.agentId);
    if (runtime === null) return { ok: false, code: "AGENT_NOT_FOUND", agentId: input.agentId };
    if (runtime.terminal === null || runtime.terminal.state === "finished") {
      return { ok: false, code: "AGENT_NOT_RUNNING", agentId: input.agentId, currentStatus: runtime.summary.status };
    }
    if (runtime.summary.machineCode !== LOCAL_MACHINE_CODE && !runtime.machineInfo.machineConnected) {
      return { ok: false, code: "MACHINE_UNREACHABLE", machineCode: runtime.summary.machineCode };
    }
    if (runtime.summary.status === "idle" || runtime.summary.status === "new_reply") {
      return {
        ok: true,
        output: { agentId: input.agentId, outcome: "already_idle", status: runtime.summary.status, interruptedAt: this.now().toISOString() },
      };
    }
    if (runtime.hcAddress === null || this.options.herdrClient.interruptTerminal === undefined) {
      return { ok: false, code: "MACHINE_UNREACHABLE", machineCode: runtime.summary.machineCode };
    }
    let res;
    try {
      res = await this.options.herdrClient.interruptTerminal({ terminal: runtime.hcAddress });
    } catch (err: unknown) {
      const kind = extractHerdrRpcErrorKind(err);
      if (kind === "finished") return { ok: false, code: "AGENT_NOT_RUNNING", agentId: input.agentId, currentStatus: runtime.summary.status };
      if (kind === "not_found") return { ok: false, code: "AGENT_NOT_FOUND", agentId: input.agentId };
      return { ok: false, code: "MACHINE_UNREACHABLE", machineCode: runtime.summary.machineCode };
    }
    const latestStatus = this.options.boardService.getAgentRuntime(input.agentId)?.summary.status ?? runtime.summary.status;
    const outcome = mapInterruptOutcome(res.outcome);
    this.options.logger.operation("agent_interrupted", { agentId: input.agentId, outcome });
    return { ok: true, output: { agentId: input.agentId, outcome, status: latestStatus, interruptedAt: this.now().toISOString() } };
  }

  cleanupExpiredImagesOnce(): Promise<number> {
    return this.images.cleanupExpiredOnce();
  }

  close(): void {
    this.unsubscribeLifecycle();
    if (this.cleanupTimer !== null) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
  }
}

export function createAgentActionService(options: AgentActionServiceOptions): AgentActionService {
  return new AgentActionServiceImpl(options);
}
