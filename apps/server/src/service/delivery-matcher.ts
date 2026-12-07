import type {
  AgentId,
  ConversationSessionId,
  OutboundMessageId,
} from "@orca-board/contract";
import { stripAgyUserWrappers } from "../adapters/agy-reader.ts";
import { scrubHomePaths } from "../adapters/path-scrubber.ts";

export interface TrackOutboundMessageInput {
  readonly messageId: OutboundMessageId;
  readonly agentId: AgentId;
  readonly text: string;
  readonly stagedImagePaths: readonly string[];
  readonly preSendSessionId: ConversationSessionId | null;
  readonly preSendByteOffset: number;
  readonly createdAtMs: number;
}

interface PendingOutboundRecord {
  readonly messageId: OutboundMessageId;
  readonly normalizedText: string;
  readonly rawImagePaths: readonly string[];
  readonly scrubbedImagePaths: readonly string[];
  readonly preSendSessionId: ConversationSessionId | null;
  readonly preSendByteOffset: number;
  readonly createdAtMs: number;
}

const PENDING_DELIVERY_TTL_MS = 10 * 60_000;

function normalizeCompareText(raw: string): string {
  return raw.replace(/\r\n/gu, "\n").replace(/\s+/gu, " ").trim();
}

function stripImagePathOccurrences(
  text: string,
  paths: readonly string[],
): string {
  let out = text;
  for (const path of paths) {
    if (path.length === 0) continue;
    out = out.replaceAll(path, " ");
  }
  return out;
}

function matchesPendingRecord(
  record: PendingOutboundRecord,
  sessionId: ConversationSessionId,
  lineStartOffset: number,
  rawOwnerText: string,
  homeDir?: string,
): boolean {
  const afterWatermark =
    record.preSendSessionId === null ||
    record.preSendSessionId !== sessionId ||
    lineStartOffset >= record.preSendByteOffset;
  if (!afterWatermark) {
    return false;
  }
  const unwrapped = stripAgyUserWrappers(rawOwnerText);
  const scrubbedUnwrapped = scrubHomePaths(unwrapped, homeDir);

  if (record.normalizedText.length === 0 && record.rawImagePaths.length > 0) {
    return record.rawImagePaths.every(
      (rawPath, i) =>
        unwrapped.includes(rawPath) ||
        scrubbedUnwrapped.includes(record.scrubbedImagePaths[i] ?? rawPath),
    );
  }

  const strippedRaw = stripImagePathOccurrences(unwrapped, record.rawImagePaths);
  const strippedScrubbed = stripImagePathOccurrences(
    scrubbedUnwrapped,
    record.scrubbedImagePaths,
  );
  const candidateA = normalizeCompareText(strippedRaw);
  const candidateB = normalizeCompareText(strippedScrubbed);
  return candidateA === record.normalizedText || candidateB === record.normalizedText;
}

export class DeliveryMatcher {
  private readonly pendingByAgent = new Map<AgentId, PendingOutboundRecord[]>();
  private readonly homeDir: string | undefined;

  constructor(homeDir?: string) {
    this.homeDir = homeDir;
  }

  track(input: TrackOutboundMessageInput): void {
    const scrubbedPaths = input.stagedImagePaths.map((p) =>
      scrubHomePaths(p, this.homeDir),
    );
    const record: PendingOutboundRecord = {
      messageId: input.messageId,
      normalizedText: normalizeCompareText(scrubHomePaths(input.text, this.homeDir)),
      rawImagePaths: [...input.stagedImagePaths],
      scrubbedImagePaths: scrubbedPaths,
      preSendSessionId: input.preSendSessionId,
      preSendByteOffset: input.preSendByteOffset,
      createdAtMs: input.createdAtMs,
    };
    const list = this.pendingByAgent.get(input.agentId);
    if (list === undefined) {
      this.pendingByAgent.set(input.agentId, [record]);
    } else {
      list.push(record);
    }
  }

  hasPending(agentId: AgentId, nowMs: number): boolean {
    this.pruneExpired(agentId, nowMs);
    return (this.pendingByAgent.get(agentId)?.length ?? 0) > 0;
  }

  matchOwnerText(params: {
    readonly agentId: AgentId;
    readonly sessionId: ConversationSessionId;
    readonly lineStartOffset: number;
    readonly rawOwnerText: string;
    readonly nowMs: number;
  }): OutboundMessageId | null {
    this.pruneExpired(params.agentId, params.nowMs);
    const list = this.pendingByAgent.get(params.agentId);
    if (list === undefined || list.length === 0) {
      return null;
    }
    for (let i = 0; i < list.length; i += 1) {
      const record = list[i];
      if (record === undefined) continue;
      if (
        matchesPendingRecord(
          record,
          params.sessionId,
          params.lineStartOffset,
          params.rawOwnerText,
          this.homeDir,
        )
      ) {
        list.splice(i, 1);
        if (list.length === 0) {
          this.pendingByAgent.delete(params.agentId);
        }
        return record.messageId;
      }
    }
    return null;
  }

  pruneExpired(agentId: AgentId, nowMs: number): void {
    const list = this.pendingByAgent.get(agentId);
    if (list === undefined) return;
    const kept = list.filter((rec) => nowMs - rec.createdAtMs <= PENDING_DELIVERY_TTL_MS);
    if (kept.length === 0) {
      this.pendingByAgent.delete(agentId);
    } else if (kept.length !== list.length) {
      this.pendingByAgent.set(agentId, kept);
    }
  }

  deleteForAgent(agentId: AgentId): void {
    this.pendingByAgent.delete(agentId);
  }
}
