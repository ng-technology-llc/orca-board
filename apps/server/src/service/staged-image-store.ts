import { randomBytes } from "node:crypto";
import { unlink } from "node:fs/promises";
import {
  ImageAttachmentIdSchema,
  LOCAL_MACHINE_CODE,
  type AgentId,
  type AllowedImageMimeType,
  type ImageAttachmentId,
  type MachineCode,
} from "@orca-board/contract";
import type { HerdrClientPort } from "../adapters/herdr-types.ts";
import type { ServerLogger } from "../adapters/logger.ts";

const UNUSED_IMAGE_TTL_MS = 15 * 60_000;
const USED_IMAGE_TTL_MS = 2 * 60 * 60_000;
const DEFAULT_CLEANUP_INTERVAL_MS = 5 * 60_000;

export interface StagedImageRecord {
  readonly imageId: ImageAttachmentId;
  readonly agentId: AgentId;
  readonly machineCode: MachineCode;
  readonly hcMachineName: string | null;
  readonly remotePath: string;
  readonly mimeType: AllowedImageMimeType;
  readonly sizeBytes: number;
  readonly uploadedAtMs: number;
  readonly expiresAtMs: number;
  usedAtMs: number | null;
}

export interface StagedImageStoreOptions {
  readonly herdrClient: HerdrClientPort;
  readonly logger: ServerLogger;
  readonly unusedTtlMs?: number;
  readonly usedTtlMs?: number;
  readonly cleanupIntervalMs?: number;
  readonly removeLocalFile?: (filePath: string) => Promise<void>;
  readonly now?: () => Date;
}

const MIME_TO_EXT: Readonly<Record<AllowedImageMimeType, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
};

export function extensionForImageMime(mimeType: AllowedImageMimeType): string {
  return MIME_TO_EXT[mimeType];
}

async function defaultRemoveLocalFile(filePath: string): Promise<void> {
  try {
    await unlink(filePath);
  } catch (err: unknown) {
    if (err instanceof Error && "code" in err && err.code === "ENOENT") {
      return;
    }
    throw err;
  }
}

export class StagedImageStore {
  private readonly records = new Map<ImageAttachmentId, StagedImageRecord>();
  private readonly herdrClient: HerdrClientPort;
  private readonly logger: ServerLogger;
  private readonly unusedTtlMs: number;
  private readonly usedTtlMs: number;
  private readonly removeLocalFile: (filePath: string) => Promise<void>;
  private readonly now: () => Date;
  private cleanupTimer: NodeJS.Timeout | null = null;

  constructor(options: StagedImageStoreOptions) {
    this.herdrClient = options.herdrClient;
    this.logger = options.logger;
    this.unusedTtlMs = options.unusedTtlMs ?? UNUSED_IMAGE_TTL_MS;
    this.usedTtlMs = options.usedTtlMs ?? USED_IMAGE_TTL_MS;
    this.removeLocalFile = options.removeLocalFile ?? defaultRemoveLocalFile;
    this.now = options.now ?? (() => new Date());
    const intervalMs = options.cleanupIntervalMs ?? DEFAULT_CLEANUP_INTERVAL_MS;
    if (intervalMs > 0) {
      this.cleanupTimer = setInterval(() => {
        void this.cleanupExpiredOnce().catch((err: unknown) => {
          this.logger.debug("periodic_image_cleanup_failed", { error: err });
        });
      }, intervalMs);
      this.cleanupTimer.unref();
    }
  }

  register(params: {
    readonly agentId: AgentId;
    readonly machineCode: MachineCode;
    readonly hcMachineName: string | null;
    readonly remotePath: string;
    readonly mimeType: AllowedImageMimeType;
    readonly sizeBytes: number;
  }): StagedImageRecord {
    const nowMs = this.now().getTime();
    const imageId = ImageAttachmentIdSchema.parse(
      `img:${randomBytes(12).toString("hex")}`,
    );
    const record: StagedImageRecord = {
      imageId,
      agentId: params.agentId,
      machineCode: params.machineCode,
      hcMachineName: params.hcMachineName,
      remotePath: params.remotePath,
      mimeType: params.mimeType,
      sizeBytes: params.sizeBytes,
      uploadedAtMs: nowMs,
      expiresAtMs: nowMs + this.unusedTtlMs,
      usedAtMs: null,
    };
    this.records.set(imageId, record);
    return record;
  }

  resolveForSend(
    agentId: AgentId,
    imageIds: readonly ImageAttachmentId[],
  ):
    | { readonly ok: true; readonly records: readonly StagedImageRecord[] }
    | { readonly ok: false; readonly missingImageId: ImageAttachmentId } {
    const nowMs = this.now().getTime();
    const resolved: StagedImageRecord[] = [];
    for (const id of imageIds) {
      const rec = this.records.get(id);
      if (rec === undefined || rec.agentId !== agentId || rec.expiresAtMs <= nowMs) {
        return { ok: false, missingImageId: id };
      }
      resolved.push(rec);
    }
    return { ok: true, records: resolved };
  }

  markUsed(imageIds: readonly ImageAttachmentId[]): void {
    const nowMs = this.now().getTime();
    for (const id of imageIds) {
      const rec = this.records.get(id);
      if (rec !== undefined) {
        rec.usedAtMs = nowMs;
      }
    }
  }

  private async deletePhysicalFile(rec: StagedImageRecord): Promise<void> {
    try {
      if (rec.machineCode === LOCAL_MACHINE_CODE) {
        await this.removeLocalFile(rec.remotePath);
        return;
      }
      if (rec.hcMachineName !== null) {
        await this.herdrClient.execOnMachine({
          machineName: rec.hcMachineName,
          machineCode: rec.machineCode,
          argv: ["rm", "-f", "--", rec.remotePath],
          timeoutSeconds: 5,
        });
      }
    } catch (err: unknown) {
      this.logger.debug("staged_image_cleanup_failed", {
        imageId: rec.imageId,
        machineCode: rec.machineCode,
        error: err,
      });
    }
  }

  async cleanupExpiredOnce(): Promise<number> {
    const nowMs = this.now().getTime();
    const expired: StagedImageRecord[] = [];
    for (const [id, rec] of [...this.records.entries()]) {
      const isExpiredUnused = rec.usedAtMs === null && rec.expiresAtMs <= nowMs;
      const isExpiredUsed =
        rec.usedAtMs !== null && nowMs - rec.usedAtMs >= this.usedTtlMs;
      if (isExpiredUnused || isExpiredUsed) {
        this.records.delete(id);
        expired.push(rec);
      }
    }
    await Promise.all(expired.map((rec) => this.deletePhysicalFile(rec)));
    return expired.length;
  }

  async cleanupForAgent(agentId: AgentId): Promise<number> {
    const doomed: StagedImageRecord[] = [];
    for (const [id, rec] of [...this.records.entries()]) {
      if (rec.agentId === agentId) {
        this.records.delete(id);
        doomed.push(rec);
      }
    }
    await Promise.all(doomed.map((rec) => this.deletePhysicalFile(rec)));
    return doomed.length;
  }

  close(): void {
    if (this.cleanupTimer !== null) {
      clearInterval(this.cleanupTimer);
      this.cleanupTimer = null;
    }
  }
}
