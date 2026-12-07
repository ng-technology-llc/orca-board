import type {
  ApproveFrontGateBlockedInput,
  ApproveFrontGateBlockedOutput,
  FrontGateBlockId,
  FrontGateBlockedItem,
  FrontGateChannel,
  FrontGateFinding,
  FrontGateFingerprint,
  GetIsolationStatusOutput,
  GithubProxyInput,
  GithubProxyOutput,
  Identity,
  ListFrontGateBlockedInput,
  ListFrontGateBlockedOutput,
  MachineCode,
  MachineIsolationStatus,
  ProjectId,
  PushCodeInput,
  PushCodeOutput,
  ResearchProxyInput,
  ResearchProxyOutput,
} from "@orca-board/contract";
import type {
  FrontGateStoragePort,
  GitBareRepoPort,
  GithubCliPort,
  ResearchLibraryPort,
} from "../../adapters/front-gate/outbound-types.ts";
import type { ServerLogger } from "../../adapters/logger.ts";
import type { AuthenticatedCredential } from "../auth-service.ts";
import type { BoardService } from "../board-service.ts";
import type { FiveCategoryLeakScanner, LeakScanResult, LeakScanSection } from "./leak-scanner.ts";
import type { OwnerQuoteMatcher } from "./owner-quote-matcher.ts";

export type FrontGateServiceError =
  | { readonly ok: false; readonly code: "FORBIDDEN"; readonly identity: Identity["kind"]; readonly procedure: string }
  | { readonly ok: false; readonly code: "OWNER_MACHINE_FORBIDDEN_FOR_ROLE"; readonly machineCode: MachineCode }
  | { readonly ok: false; readonly code: "BOARD_DEVICE_CREDENTIAL_REQUIRED"; readonly procedure: string }
  | { readonly ok: false; readonly code: "FRONT_GATE_BLOCK_NOT_FOUND"; readonly blockId: FrontGateBlockId }
  | { readonly ok: false; readonly code: "FRONT_GATE_APPROVAL_FORBIDDEN"; readonly blockId: FrontGateBlockId; readonly reason: string }
  | { readonly ok: false; readonly code: "FRONT_GATE_BLOCK_ALREADY_APPROVED"; readonly blockId: FrontGateBlockId }
  | { readonly ok: false; readonly code: "FRONT_GATE_FINGERPRINT_MISMATCH"; readonly blockId: FrontGateBlockId }
  | { readonly ok: false; readonly code: "GITHUB_ACTION_NOT_ALLOWED"; readonly action: string }
  | { readonly ok: false; readonly code: "PROJECT_REPO_NOT_REGISTERED"; readonly projectId: ProjectId }
  | { readonly ok: false; readonly code: "MACHINE_UNREACHABLE"; readonly machineCode: MachineCode }
  | { readonly ok: false; readonly code: "FRONT_GATE_SCANNER_UNAVAILABLE"; readonly reason: string }
  | { readonly ok: false; readonly code: "FRONT_GATE_UPSTREAM_FAILED"; readonly channel: FrontGateChannel; readonly reason: string };

export type PushCodeServiceResult = { readonly ok: true; readonly output: PushCodeOutput } | FrontGateServiceError;
export type GithubProxyServiceResult = { readonly ok: true; readonly output: GithubProxyOutput } | FrontGateServiceError;
export type ResearchProxyServiceResult = { readonly ok: true; readonly output: ResearchProxyOutput } | FrontGateServiceError;
export type ApproveBlockedServiceResult = { readonly ok: true; readonly output: ApproveFrontGateBlockedOutput } | FrontGateServiceError;

export interface FrontGateServiceOptions {
  readonly store: FrontGateStoragePort;
  readonly boardService?: BoardService;
  readonly leakScanner: FiveCategoryLeakScanner;
  readonly ownerQuoteMatcher: OwnerQuoteMatcher;
  readonly gitBareRepo: GitBareRepoPort;
  readonly githubCli: GithubCliPort;
  readonly researchLibrary: ResearchLibraryPort;
  readonly logger: ServerLogger;
  readonly protectedBranches?: readonly string[];
  readonly allowedGitAuthorEmail?: string;
  readonly maxBinaryFileBytes?: number;
  readonly maxSingleFileBytes?: number;
  readonly maxTotalDiffBytes?: number;
  readonly maxPushCommits?: number;
  readonly extraPrivateHosts?: readonly string[];
  readonly resolveMachineHcName?: (machineCode: MachineCode) => string | null;
  readonly initialIsolationStatuses?: readonly MachineIsolationStatus[];
  readonly now?: () => Date;
}

export interface FrontGateService {
  recordOwnerMessage(text: string): void;
  reloadOwnerMessages(messages: readonly string[]): void;
  inspectOutboundText(sections: readonly LeakScanSection[]): Promise<LeakScanResult>;
  pushCode(caller: AuthenticatedCredential, input: PushCodeInput): Promise<PushCodeServiceResult>;
  githubProxy(caller: AuthenticatedCredential, input: GithubProxyInput): Promise<GithubProxyServiceResult>;
  researchProxy(caller: AuthenticatedCredential, input: ResearchProxyInput): Promise<ResearchProxyServiceResult>;
  listBlocked(input?: ListFrontGateBlockedInput): ListFrontGateBlockedOutput;
  approveBlocked(caller: AuthenticatedCredential, input: ApproveFrontGateBlockedInput): ApproveBlockedServiceResult;
  getIsolationStatus(): GetIsolationStatusOutput;
  setIsolationStatuses(statuses: readonly MachineIsolationStatus[]): GetIsolationStatusOutput;
  updateMachineIsolationStatus(status: MachineIsolationStatus): GetIsolationStatusOutput;
}

export interface FrontGateInternalHooks {
  readonly checkOutboundAccess: (
    caller: AuthenticatedCredential,
    projectId: ProjectId | null,
    procedure: string,
  ) => FrontGateServiceError | null;
  readonly resolveHcMachineName: (machineCode: MachineCode) => string | null;
  readonly tryConsumeApproval: (params: {
    readonly caller: AuthenticatedCredential;
    readonly channel: FrontGateChannel;
    readonly action: string;
    readonly projectId: ProjectId | null;
    readonly contentFingerprint: FrontGateFingerprint;
    readonly currentFindings: readonly FrontGateFinding[];
  }) => FrontGateBlockId | null;
  readonly recordBlockAndNotify: (params: {
    readonly caller: AuthenticatedCredential;
    readonly channel: FrontGateChannel;
    readonly action: string;
    readonly projectId: ProjectId | null;
    readonly targetSummary: string;
    readonly contentFingerprint: FrontGateFingerprint;
    readonly findings: readonly FrontGateFinding[];
  }) => FrontGateBlockedItem;
  readonly recordAllowedAudit: (params: {
    readonly caller: AuthenticatedCredential;
    readonly channel: FrontGateChannel;
    readonly action: string;
    readonly projectId: ProjectId | null;
    readonly contentFingerprint: FrontGateFingerprint;
    readonly findings: readonly FrontGateFinding[];
    readonly approvedBlockId: FrontGateBlockId | null;
  }) => void;
}
