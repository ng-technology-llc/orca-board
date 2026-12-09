import type {
  FrontGateBlockId,
  FrontGateBlockedItem,
  FrontGateChannel,
  FrontGateFinding,
  FrontGateFindingCategory,
  FrontGateFingerprint,
  GitBranchName,
  GithubProxyOperation,
  GithubRepoSlug,
  IdentityKind,
  MachineCode,
  ProjectId,
  ResearchProxyInput,
} from "@orca-board/contract";

export interface ScanLabeledLine {
  readonly location: string;
  readonly text: string;
  readonly isPath?: boolean;
}

/**
 * Pure structural mirror of `@orca-board/leak-scan`'s `ScanVirtualFile`
 * so `outbound-types.ts` stays a pure type-only boundary module (ADR 0022).
 */
export interface OutboundVirtualFile {
  readonly relPath?: string;
  readonly locationPrefix: string;
  readonly safeLocationPrefix?: string;
  readonly lines: readonly ScanLabeledLine[];
}

export interface GitleaksLeakHit {
  readonly category: "secret" | "private_word";
  readonly location: string;
}

export type GitleaksTextScanOutcome =
  | { readonly kind: "clean" }
  | { readonly kind: "leaks"; readonly hits: readonly GitleaksLeakHit[] }
  | { readonly kind: "unavailable"; readonly reason: string };

export interface GitleaksScannerPort {
  scanVirtualFiles(params: {
    readonly files: readonly OutboundVirtualFile[];
    readonly defaultConfigPath?: string;
  }): Promise<GitleaksTextScanOutcome>;
}

interface BareCommitFileChange {
  readonly mode: string;
  readonly path: string;
  readonly oldPath?: string;
  readonly status: string;
  readonly sizeBytes: number;
  readonly isBinary: boolean;
  readonly isLfsPointer: boolean;
}

export interface BareCommitInspection {
  readonly sha: string;
  readonly authorName: string;
  readonly authorEmail: string;
  readonly committerName: string;
  readonly committerEmail: string;
  readonly message: string;
  readonly isMerge: boolean;
  readonly changedFiles: readonly BareCommitFileChange[];
}

export interface PreparedBundleInspection {
  readonly remoteDefaultBranch: string | null;
  readonly bundleHeads: readonly string[];
  readonly headSha: string | null;
  readonly commits: readonly BareCommitInspection[];
  readonly virtualFiles: readonly OutboundVirtualFile[];
  readonly trustedGitleaksConfigPath: string | null;
  readonly cleanup: () => Promise<void>;
  readonly pushStagingRef: (params: {
    readonly branch: GitBranchName;
    readonly forceWithLease: boolean;
  }) => Promise<
    | { readonly ok: true }
    | { readonly ok: false; readonly reason: string }
  >;
}

export type PrepareBundleResult =
  | { readonly ok: true; readonly prepared: PreparedBundleInspection }
  | {
      readonly ok: false;
      readonly kind: "invalid_bundle" | "disallowed_ref" | "upstream_failed";
      readonly reason: string;
      readonly location: string;
    };

export interface GitBareRepoPort {
  fetchBundleFromMachine(params: {
    readonly machineCode: MachineCode;
    readonly hcMachineName: string;
    readonly repoPath: string;
    readonly branch: GitBranchName;
    readonly baseRef?: string;
  }): Promise<
    | { readonly ok: true; readonly bundleBytes: Buffer }
    | { readonly ok: false; readonly kind: "unreachable" | "failed"; readonly reason: string }
  >;
  prepareAndInspectBundle(params: {
    readonly projectId: ProjectId;
    readonly remoteUrl: string;
    readonly branch: GitBranchName;
    readonly bundleBytes: Buffer;
    readonly maxSingleFileBytes?: number;
    readonly maxTotalDiffBytes?: number;
    readonly maxPushCommits?: number;
  }): Promise<PrepareBundleResult>;
}

export type GithubExecuteResult =
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly reason: string };

export interface GithubCliPort {
  execute(params: {
    readonly repo: GithubRepoSlug;
    readonly operation: GithubProxyOperation;
  }): Promise<GithubExecuteResult>;
}

export type ResearchExecuteResult =
  | { readonly ok: true; readonly data: unknown }
  | { readonly ok: false; readonly reason: string };

export interface ResearchLibraryPort {
  execute(input: ResearchProxyInput): Promise<ResearchExecuteResult>;
}

export interface FrontGateAuditEntry {
  readonly id: string;
  readonly eventType: "blocked" | "approved" | "allowed_by_approval" | "allowed_clean";
  readonly createdAt: string;
  readonly actorKind: IdentityKind;
  readonly actorLabel: string;
  readonly projectId: ProjectId | null;
  readonly channel: FrontGateChannel;
  readonly action: string;
  readonly categories: readonly FrontGateFindingCategory[];
  readonly locations: readonly string[];
  readonly contentFingerprint: FrontGateFingerprint;
  readonly blockId: FrontGateBlockId | null;
  readonly approvedBy: "owner" | null;
}

export interface SaveBlockedItemInput {
  readonly id: FrontGateBlockId;
  readonly createdAt: string;
  readonly channel: FrontGateChannel;
  readonly action: string;
  readonly projectId: ProjectId | null;
  readonly actorKind: IdentityKind;
  readonly actorLabel: string;
  readonly actorScope: string;
  readonly targetSummary: string;
  readonly contentFingerprint: FrontGateFingerprint;
  readonly allowable: boolean;
  readonly findings: readonly FrontGateFinding[];
}

export interface FrontGatePushedCommitRecord {
  readonly projectId: ProjectId;
  readonly githubRepo: GithubRepoSlug;
  readonly commitSha: string;
  readonly branch: GitBranchName;
  readonly allNoreply: boolean;
  readonly actorKind: IdentityKind;
  readonly actorLabel: string;
  readonly approvedBlockId: FrontGateBlockId | null;
  readonly pushedAt: string;
}

export interface FrontGatePushedCommitsStoragePort {
  recordPushedCommits(records: readonly FrontGatePushedCommitRecord[]): void;
  listPushedCommitsByShas(params: {
    readonly projectId: ProjectId;
    readonly commitShas: readonly string[];
  }): readonly FrontGatePushedCommitRecord[];
  listPushedCommitsByRepoAndShas(params: {
    readonly githubRepo: GithubRepoSlug;
    readonly commitShas: readonly string[];
  }): readonly FrontGatePushedCommitRecord[];
}

export interface FrontGateMergeApiRequest {
  readonly method: "GET" | "PUT";
  readonly path: string;
  readonly body?: unknown;
}

export type FrontGateMergeApiResponse =
  | {
      readonly kind: "response";
      readonly status: number;
      readonly headers: Readonly<Record<string, string>>;
      readonly body: unknown;
    }
  | {
      readonly kind: "network_error";
      readonly reason: string;
    }
  | {
      readonly kind: "client_error";
      readonly reason: string;
    };

export type FrontGateMergeApiRunner = (
  request: FrontGateMergeApiRequest,
) => Promise<FrontGateMergeApiResponse>;

export interface RebaseMergeInput {
  readonly repo: GithubRepoSlug;
  readonly prNumber: number;
  readonly expectedHeadSha: string;
}

export type RebaseMergeOutcome =
  | { readonly kind: "merged"; readonly mergedSha: string }
  | { readonly kind: "already_merged"; readonly headSha: string }
  | { readonly kind: "conflict_rework"; readonly reason: string; readonly status: number }
  | { readonly kind: "hard_reject"; readonly reason: string; readonly status: number | null }
  | {
      readonly kind: "transient";
      readonly reason: string;
      readonly status: number | null;
      readonly retryAfterSeconds: number | null;
    };

export interface FrontGateMergePort {
  rebaseMerge(params: RebaseMergeInput): Promise<RebaseMergeOutcome>;
}

export interface FrontGateStoragePort extends FrontGatePushedCommitsStoragePort {
  saveBlockedItem(input: SaveBlockedItemInput): FrontGateBlockedItem;
  getBlockedItem(blockId: FrontGateBlockId): FrontGateBlockedItem | null;
  listBlockedItems(params: {
    readonly status: "pending" | "approved" | "consumed" | "all";
    readonly limit: number;
  }): readonly FrontGateBlockedItem[];
  countPendingBlockedItems(): number;
  findApprovedCandidates(params: {
    readonly channel: FrontGateChannel;
    readonly action: string;
    readonly projectId: ProjectId | null;
    readonly actorScope: string;
    readonly contentFingerprint: FrontGateFingerprint;
  }): readonly FrontGateBlockedItem[];
  approveBlockedItem(params: {
    readonly blockId: FrontGateBlockId;
    readonly approvedAt: string;
  }): FrontGateBlockedItem | null;
  consumeApprovedItem(params: {
    readonly blockId: FrontGateBlockId;
    readonly consumedAt: string;
  }): FrontGateBlockedItem | null;
  appendAuditEntry(entry: FrontGateAuditEntry): void;
  listAuditEntries(limit: number): readonly FrontGateAuditEntry[];
  registerProjectRepo(params: {
    readonly projectId: ProjectId;
    readonly githubRepo: GithubRepoSlug;
    readonly remoteUrl: string;
    readonly updatedAt: string;
  }): void;
  getProjectRepo(projectId: ProjectId): {
    readonly projectId: ProjectId;
    readonly githubRepo: GithubRepoSlug;
    readonly remoteUrl: string;
  } | null;
}
