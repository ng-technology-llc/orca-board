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
}

export interface GitleaksLeakHit {
  readonly location: string;
}

export type GitleaksTextScanOutcome =
  | { readonly kind: "clean" }
  | { readonly kind: "leaks"; readonly hits: readonly GitleaksLeakHit[] }
  | { readonly kind: "unavailable"; readonly reason: string };

export interface GitleaksScannerPort {
  scanLabeledLines(params: {
    readonly lines: readonly ScanLabeledLine[];
    readonly mode: "secret" | "private_word";
  }): Promise<GitleaksTextScanOutcome>;
  scanBareRepoCommits(params: {
    readonly bareRepoDir: string;
    readonly stagingRef: string;
    readonly mode: "secret" | "private_word";
  }): Promise<GitleaksTextScanOutcome>;
}

export interface BareCommitFileChange {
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
  readonly addedLines: readonly ScanLabeledLine[];
}

export interface PreparedBundleInspection {
  readonly bareRepoDir: string;
  readonly stagingRef: string;
  readonly remoteDefaultBranch: string | null;
  readonly bundleHeads: readonly string[];
  readonly headSha: string | null;
  readonly commits: readonly BareCommitInspection[];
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

export interface FrontGateStoragePort {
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
