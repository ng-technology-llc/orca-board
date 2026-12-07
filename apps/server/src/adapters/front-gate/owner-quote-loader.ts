import { LOCAL_MACHINE_CODE, OutputRefIdSchema } from "@orca-board/contract";
import { createAgyConversationReader } from "../agy-reader.ts";
import { createClaudeConversationReader } from "../claude-reader.ts";
import type { ProviderConversationReader } from "../conversation-types.ts";
import { createLocalFileSliceReader, type FileSliceReaderPort } from "../local-file-slice-reader.ts";
import type { StoragePort, StoredConversationSession } from "../sqlite-store.ts";

export interface LoadOwnerQuotesOptions {
  readonly store: StoragePort;
  readonly localFileReader?: FileSliceReaderPort;
  readonly maxMessages?: number;
}

const DEFAULT_MAX_RELOADED_MESSAGES = 1000;
const MAX_SESSION_READ_BYTES = 4 * 1024 * 1024;
const DUMMY_OUTPUT_REF = OutputRefIdSchema.parse("out:00000000");

function collectOwnerTextsFromEffects(
  effects: ReturnType<ProviderConversationReader["parseLine"]>,
  out: string[],
): void {
  for (const eff of effects) {
    if (eff.kind !== "append") continue;
    const candidate = eff.rawOwnerText ?? (eff.block.kind === "owner_message" ? eff.block.text : null);
    if (candidate !== null && candidate.trim().length > 0) {
      out.push(candidate.trim());
    }
  }
}

function extractOwnerTextsFromLines(
  rawText: string,
  session: StoredConversationSession,
  filePath: string,
  providerReader: ProviderConversationReader,
): readonly string[] {
  const texts: string[] = [];
  let offset = 0;
  for (const line of rawText.split("\n")) {
    if (line.trim().length > 0) {
      const effects = providerReader.parseLine(line, {
        sessionId: session.sessionId,
        byteOffset: offset,
        filePath,
        fullFilePath: session.fullFilePath,
        registerOutput: () => DUMMY_OUTPUT_REF,
      });
      collectOwnerTextsFromEffects(effects, texts);
    }
    offset += Buffer.byteLength(line, "utf8") + 1;
  }
  return texts;
}

async function readSessionOwnerMessages(
  reader: FileSliceReaderPort,
  session: StoredConversationSession,
  providerReader: ProviderConversationReader,
): Promise<readonly string[]> {
  if (session.filePath === null) return [];
  const st = await reader.statFile(session.filePath);
  if (!st.exists || st.sizeBytes === 0) return [];
  const startByte = Math.max(0, st.sizeBytes - MAX_SESSION_READ_BYTES);
  const length = Math.min(st.sizeBytes, MAX_SESSION_READ_BYTES);
  const slice = await reader.readRange(session.filePath, startByte, length);
  return extractOwnerTextsFromLines(
    slice.bytes.toString("utf8"),
    session,
    session.filePath,
    providerReader,
  );
}

/**
 * Reloads recent owner-authored user messages from persisted local conversation
 * files into memory on backend startup (ADR 0018: never stored in SQLite).
 */
export async function loadOwnerMessagesFromConversationFiles(
  options: LoadOwnerQuotesOptions,
): Promise<readonly string[]> {
  const reader = options.localFileReader ?? createLocalFileSliceReader();
  const maxMessages = options.maxMessages ?? DEFAULT_MAX_RELOADED_MESSAGES;
  const readers: ReadonlyMap<string, ProviderConversationReader> = new Map([
    ["claude_code", createClaudeConversationReader()],
    ["agy", createAgyConversationReader()],
  ]);
  const messages: string[] = [];

  for (const agent of options.store.listAgentRecords()) {
    if (agent.machineCode !== LOCAL_MACHINE_CODE) continue;
    for (const session of options.store.listConversationSessions(agent.agentId)) {
      const providerReader = readers.get(session.provider);
      if (providerReader === undefined) continue;
      messages.push(...(await readSessionOwnerMessages(reader, session, providerReader)));
    }
  }
  return messages.slice(-maxMessages);
}
