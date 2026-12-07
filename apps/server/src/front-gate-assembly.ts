import { hostname } from "node:os";
import type { ServerConfig } from "./adapters/config.ts";
import {
  createDefaultFrontGatePorts,
  type FrontGateOutboundPorts,
} from "./adapters/front-gate/create-front-gate-ports.ts";
import type { FrontGateStoragePort } from "./adapters/front-gate/outbound-types.ts";
import { loadOwnerMessagesFromConversationFiles } from "./adapters/front-gate/owner-quote-loader.ts";
import type { HerdrClientPort } from "./adapters/herdr-types.ts";
import type { FileSliceReaderPort } from "./adapters/local-file-slice-reader.ts";
import type { ServerLogger } from "./adapters/logger.ts";
import type { PerMachineSerialQueue } from "./adapters/remote-file-slice-reader.ts";
import type { StoragePort } from "./adapters/sqlite-store.ts";
import type { BoardService } from "./service/board-service.ts";
import {
  createFrontGateService,
  type FrontGateService,
} from "./service/front-gate/front-gate-service.ts";
import { createFiveCategoryLeakScanner } from "./service/front-gate/leak-scanner.ts";
import { createOwnerQuoteMatcher } from "./service/front-gate/owner-quote-matcher.ts";

export type { FrontGateOutboundPorts, FrontGateService, FrontGateStoragePort };

export function assembleFrontGateService(params: {
  readonly config: ServerConfig;
  readonly frontGateStore: FrontGateStoragePort;
  readonly boardService: BoardService;
  readonly herdrClient: HerdrClientPort;
  readonly logger: ServerLogger;
  readonly homeDir: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly portOverrides?: Partial<FrontGateOutboundPorts>;
  readonly now?: () => Date;
}): FrontGateService {
  const { config } = params;
  const ports = createDefaultFrontGatePorts({
    config,
    herdrClient: params.herdrClient,
    ...(params.env !== undefined ? { env: params.env } : {}),
    ...(params.portOverrides !== undefined ? { overrides: params.portOverrides } : {}),
  });
  const ownerQuoteMatcher = createOwnerQuoteMatcher({
    proseThresholdUnits: config.frontGate.owner_quote_prose_threshold_units,
    unstrippedThresholdUnits: config.frontGate.owner_quote_unstripped_threshold_units,
    shingleK: config.frontGate.owner_quote_shingle_k,
    maxGapTokens: config.frontGate.owner_quote_max_gap_tokens,
  });
  const hostnames = [hostname(), ...config.frontGate.tailscale_hostnames];
  const leakScanner = createFiveCategoryLeakScanner({
    gitleaksScanner: ports.gitleaksScanner,
    ownerQuoteMatcher,
    homeDir: params.homeDir,
    hostnames,
    ownerEmails: config.frontGate.owner_emails,
  });
  return createFrontGateService({
    store: params.frontGateStore,
    boardService: params.boardService,
    leakScanner,
    ownerQuoteMatcher,
    gitBareRepo: ports.gitBareRepo,
    githubCli: ports.githubCli,
    researchLibrary: ports.researchLibrary,
    logger: params.logger,
    protectedBranches: config.frontGate.protected_branches,
    maxBinaryFileBytes: config.frontGate.max_binary_file_bytes,
    maxSingleFileBytes: config.frontGate.max_single_file_bytes,
    maxTotalDiffBytes: config.frontGate.max_total_diff_bytes,
    maxPushCommits: config.frontGate.max_push_commits,
    extraPrivateHosts: hostnames,
    ...(config.frontGate.allowed_git_author_email !== undefined
      ? { allowedGitAuthorEmail: config.frontGate.allowed_git_author_email }
      : {}),
    ...(params.now !== undefined ? { now: params.now } : {}),
  });
}

export async function reloadFrontGateOwnerQuotes(params: {
  readonly frontGateService: FrontGateService;
  readonly store: StoragePort;
  readonly localFileReader?: FileSliceReaderPort;
  readonly herdrClient?: HerdrClientPort;
  readonly remoteQueue?: PerMachineSerialQueue;
  readonly remoteExecTimeoutSeconds?: number;
  readonly logger?: ServerLogger;
}): Promise<void> {
  const messages = await loadOwnerMessagesFromConversationFiles({
    store: params.store,
    ...(params.localFileReader !== undefined ? { localFileReader: params.localFileReader } : {}),
    ...(params.herdrClient !== undefined ? { herdrClient: params.herdrClient } : {}),
    ...(params.remoteQueue !== undefined ? { remoteQueue: params.remoteQueue } : {}),
    ...(params.remoteExecTimeoutSeconds !== undefined ? { remoteExecTimeoutSeconds: params.remoteExecTimeoutSeconds } : {}),
    ...(params.logger !== undefined ? { logger: params.logger } : {}),
  });
  params.frontGateService.reloadOwnerMessages(messages);
}
