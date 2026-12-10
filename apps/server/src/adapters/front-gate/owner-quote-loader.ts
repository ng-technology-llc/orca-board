import { LOCAL_MACHINE_CODE, type MachineCode } from "@orca-board/contract";
import {
  extractOwnerMessagesFromConversation,
  type OwnerQuoteConversationFormat,
} from "@orca-board/leak-scan";
import type { HerdrClientPort } from "../herdr-types.ts";
import { createLocalFileSliceReader, type FileSliceReaderPort } from "../local-file-slice-reader.ts";
import type { ServerLogger } from "../logger.ts";
import {
  PerMachineSerialQueue,
  createRemoteFileSliceReader,
} from "../remote-file-slice-reader.ts";
import type { StoragePort, StoredConversationSession } from "../sqlite-store.ts";

export interface LoadOwnerQuotesOptions {
  readonly store: StoragePort;
  readonly localFileReader?: FileSliceReaderPort;
  readonly herdrClient?: HerdrClientPort;
  readonly remoteQueue?: PerMachineSerialQueue;
  readonly remoteExecTimeoutSeconds?: number;
  readonly logger?: ServerLogger;
  readonly maxMessages?: number;
}

const DEFAULT_MAX_RELOADED_MESSAGES = 1000;
const MAX_SESSION_READ_BYTES = 4 * 1024 * 1024;
const DEFAULT_REMOTE_TIMEOUT_SECONDS = 15;

function toQuoteConversationFormat(provider: string): OwnerQuoteConversationFormat | null {
  if (provider === "claude_code" || provider === "agy") {
    return provider;
  }
  return null;
}

async function readSessionOwnerMessages(
  reader: FileSliceReaderPort,
  session: StoredConversationSession,
  format: OwnerQuoteConversationFormat,
): Promise<readonly string[]> {
  if (session.filePath === null) return [];
  const st = await reader.statFile(session.filePath);
  if (!st.exists || st.sizeBytes === 0) return [];
  const startByte = Math.max(0, st.sizeBytes - MAX_SESSION_READ_BYTES);
  const length = Math.min(st.sizeBytes, MAX_SESSION_READ_BYTES);
  const slice = await reader.readRange(session.filePath, startByte, length);
  return extractOwnerMessagesFromConversation(format, slice.bytes.toString("utf8"));
}

function resolveReaderForMachine(params: {
  readonly machineCode: MachineCode;
  readonly localReader: FileSliceReaderPort;
  readonly machineNames: ReadonlyMap<MachineCode, string>;
  readonly herdrClient: HerdrClientPort | undefined;
  readonly remoteQueue: PerMachineSerialQueue;
  readonly timeoutSeconds: number;
}): FileSliceReaderPort | null {
  if (params.machineCode === LOCAL_MACHINE_CODE) return params.localReader;
  if (params.herdrClient === undefined) return null;
  const hcName = params.machineNames.get(params.machineCode);
  if (hcName === undefined || hcName.length === 0) return null;
  return createRemoteFileSliceReader({
    herdrClient: params.herdrClient,
    machineName: hcName,
    machineCode: params.machineCode,
    timeoutSeconds: params.timeoutSeconds,
    queue: params.remoteQueue,
  });
}

async function readAgentSessionQuotes(params: {
  readonly reader: FileSliceReaderPort;
  readonly machineCode: MachineCode;
  readonly sessions: readonly StoredConversationSession[];
  readonly logger: ServerLogger | undefined;
  readonly out: string[];
}): Promise<void> {
  for (const session of params.sessions) {
    const format = toQuoteConversationFormat(session.provider);
    if (format === null) continue;
    try {
      params.out.push(...(await readSessionOwnerMessages(params.reader, session, format)));
    } catch (err: unknown) {
      params.logger?.warn("front_gate_quote_reload_failed", {
        machineCode: params.machineCode,
        provider: session.provider,
        errorName: err instanceof Error ? err.name : "unknown",
      });
    }
  }
}

/**
 * Reloads recent owner-authored messages from both local (`m1`) and remote AI
 * account (`m2`, etc.) conversation files into memory on backend startup
 * (ADR 0018: never stored in SQLite).
 */
export async function loadOwnerMessagesFromConversationFiles(
  options: LoadOwnerQuotesOptions,
): Promise<readonly string[]> {
  const localReader = options.localFileReader ?? createLocalFileSliceReader();
  const maxMessages = options.maxMessages ?? DEFAULT_MAX_RELOADED_MESSAGES;
  const remoteQueue = options.remoteQueue ?? new PerMachineSerialQueue();
  const timeoutSeconds = options.remoteExecTimeoutSeconds ?? DEFAULT_REMOTE_TIMEOUT_SECONDS;
  const machineNames = new Map<MachineCode, string>(
    options.store.listMachines().map((m) => [m.machineCode, m.lastHcName]),
  );
  const messages: string[] = [];

  for (const agent of options.store.listAgentRecords()) {
    const reader = resolveReaderForMachine({
      machineCode: agent.machineCode, localReader, machineNames,
      herdrClient: options.herdrClient, remoteQueue, timeoutSeconds,
    });
    if (reader === null) continue;
    await readAgentSessionQuotes({
      reader, machineCode: agent.machineCode,
      sessions: options.store.listConversationSessions(agent.agentId),
      logger: options.logger, out: messages,
    });
  }
  return messages.slice(-maxMessages);
}
