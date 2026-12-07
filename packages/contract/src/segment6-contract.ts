import type {
  InferContractRouterInputs,
  InferContractRouterOutputs,
} from "@orpc/contract";
import {
  GetIsolationStatusOutputSchema,
  MachineIsolationStatusSchema,
} from "./isolation-status.ts";
import { defineProcedure } from "./procedure.ts";
import { MACHINE_UNREACHABLE_ERROR } from "./segment3-errors.ts";
import { BOARD_DEVICE_CREDENTIAL_REQUIRED_ERROR } from "./segment5-errors.ts";
import {
  FRONT_GATE_APPROVAL_FORBIDDEN_ERROR,
  FRONT_GATE_BLOCK_ALREADY_APPROVED_ERROR,
  FRONT_GATE_BLOCK_NOT_FOUND_ERROR,
  FRONT_GATE_FINGERPRINT_MISMATCH_ERROR,
  FRONT_GATE_SCANNER_UNAVAILABLE_ERROR,
  FRONT_GATE_UPSTREAM_FAILED_ERROR,
  GITHUB_ACTION_NOT_ALLOWED_ERROR,
  PROJECT_REPO_NOT_REGISTERED_ERROR,
} from "./segment6-errors.ts";
import {
  FrontGateChangedEventSchema,
  IsolationStatusChangedEventSchema,
} from "./segment6-events.ts";
import {
  ApproveFrontGateBlockedInputSchema,
  ApproveFrontGateBlockedOutputSchema,
  FrontGateBlockedItemSchema,
  FrontGateFindingSchema,
  GithubProxyInputSchema,
  GithubProxyOutputSchema,
  ListFrontGateBlockedInputSchema,
  ListFrontGateBlockedOutputSchema,
  PushCodeInputSchema,
  PushCodeOutputSchema,
  ResearchProxyInputSchema,
  ResearchProxyOutputSchema,
} from "./segment6-schemas.ts";
import { OWNER_MACHINE_FORBIDDEN_FOR_ROLE_ERROR } from "./segment7-errors.ts";
import { computeContractVersion } from "./version.ts";

const OUTBOUND_CALLER_ACCESS = {
  auth: "bearer",
  allowedIdentities: ["owner", "role"],
} as const;

const OUTBOUND_CALLER_SCOPE = {
  owner: "all",
  role: "bound_project",
} as const;

const OWNER_ONLY_ACCESS = {
  auth: "bearer",
  allowedIdentities: ["owner"],
} as const;

export const pushCodeProcedure = defineProcedure({
  method: "POST",
  path: "/front-gate/push",
  summary: "Inspect a git bundle in an isolated bare repo and push a branch",
  description:
    "Fetches commits from the AI account as a git bundle (never running owner git inside the AI working tree), validates single branch ref, noreply author/committer, commit messages, merge-commit diffs, protected workflows/check configs, submodules, LFS, binary size, and all five leak categories inside a bare staging repository before pushing with owner credentials. Role credentials are strictly locked to their bound project and rejected from touching the owner account machine.",
  tags: ["front-gate"],
  access: OUTBOUND_CALLER_ACCESS,
  scope: OUTBOUND_CALLER_SCOPE,
  cli: { exposeToAiCli: true },
})
  .errors({
    ...OWNER_MACHINE_FORBIDDEN_FOR_ROLE_ERROR,
    ...PROJECT_REPO_NOT_REGISTERED_ERROR,
    ...MACHINE_UNREACHABLE_ERROR,
    ...FRONT_GATE_SCANNER_UNAVAILABLE_ERROR,
    ...FRONT_GATE_UPSTREAM_FAILED_ERROR,
  })
  .input(PushCodeInputSchema)
  .output(PushCodeOutputSchema);

export const githubProxyProcedure = defineProcedure({
  method: "POST",
  path: "/front-gate/github",
  summary: "Execute an allowlisted GitHub read or write operation via front gate",
  description:
    "Proxies strictly allowlisted GitHub issue and PR operations locked to the caller's bound project repository. Write payloads pass all five leak categories before submission; non-allowlisted operations such as gists, releases, workflow dispatch, merges, deletes, and repository settings are rejected.",
  tags: ["front-gate"],
  access: OUTBOUND_CALLER_ACCESS,
  scope: OUTBOUND_CALLER_SCOPE,
  cli: { exposeToAiCli: true },
})
  .errors({
    ...GITHUB_ACTION_NOT_ALLOWED_ERROR,
    ...PROJECT_REPO_NOT_REGISTERED_ERROR,
    ...FRONT_GATE_SCANNER_UNAVAILABLE_ERROR,
    ...FRONT_GATE_UPSTREAM_FAILED_ERROR,
  })
  .input(GithubProxyInputSchema)
  .output(GithubProxyOutputSchema);

export const researchProxyProcedure = defineProcedure({
  method: "POST",
  path: "/front-gate/research",
  summary: "Read or write the shared research library via front gate",
  description:
    "Proxies shared Memos research library requests. Read responses scrub private and internal network addresses before returning; write payloads pass all five leak categories before submission.",
  tags: ["front-gate"],
  access: OUTBOUND_CALLER_ACCESS,
  scope: OUTBOUND_CALLER_SCOPE,
  cli: { exposeToAiCli: true },
})
  .errors({
    ...FRONT_GATE_SCANNER_UNAVAILABLE_ERROR,
    ...FRONT_GATE_UPSTREAM_FAILED_ERROR,
  })
  .input(ResearchProxyInputSchema)
  .output(ResearchProxyOutputSchema);

export const listFrontGateBlockedProcedure = defineProcedure({
  method: "GET",
  path: "/front-gate/blocked",
  summary: "List blocked outbound requests without sensitive content",
  description:
    "Owner-only endpoint returning blocked outbound records (actor, channel, finding categories and locations, content fingerprint, approvability, and approval metadata). Never returns matched text, private word rules, or secret values.",
  tags: ["front-gate"],
  access: OWNER_ONLY_ACCESS,
  cli: { exposeToAiCli: false },
})
  .input(ListFrontGateBlockedInputSchema)
  .output(ListFrontGateBlockedOutputSchema);

export const approveFrontGateBlockedProcedure = defineProcedure({
  method: "POST",
  path: "/front-gate/blocked/{blockId}/approve",
  summary: "Approve one non-secret blocked outbound item by exact content fingerprint",
  description:
    "Owner-only endpoint requiring a paired board device credential. Approves a blocked item strictly for its exact contentFingerprint; rejects any item containing secret or non-approvable git policy findings.",
  tags: ["front-gate"],
  access: OWNER_ONLY_ACCESS,
  cli: { exposeToAiCli: false },
})
  .errors({
    ...BOARD_DEVICE_CREDENTIAL_REQUIRED_ERROR,
    ...FRONT_GATE_BLOCK_NOT_FOUND_ERROR,
    ...FRONT_GATE_APPROVAL_FORBIDDEN_ERROR,
    ...FRONT_GATE_BLOCK_ALREADY_APPROVED_ERROR,
    ...FRONT_GATE_FINGERPRINT_MISMATCH_ERROR,
  })
  .input(ApproveFrontGateBlockedInputSchema)
  .output(ApproveFrontGateBlockedOutputSchema);

export const getIsolationStatusProcedure = defineProcedure({
  method: "GET",
  path: "/front-gate/isolation",
  summary: "Read current AI account isolation and self-check status",
  description:
    "Owner-only endpoint returning whether AI account isolation is active and passing self-checks, degraded without an AI account, or halted due to a failed isolation self-check (ADR 0018). Never exposes local paths, environment values, or credentials.",
  tags: ["front-gate"],
  access: OWNER_ONLY_ACCESS,
  cli: { exposeToAiCli: false },
}).output(GetIsolationStatusOutputSchema);

/**
 * Segment 6 front-gate outbound inspection and proxy sub-contract
 * (ADR 0018 & decisions #52).
 */
export const segment6Contract = {
  frontGate: {
    pushCode: pushCodeProcedure,
    githubProxy: githubProxyProcedure,
    researchProxy: researchProxyProcedure,
    listBlocked: listFrontGateBlockedProcedure,
    approveBlocked: approveFrontGateBlockedProcedure,
    getIsolationStatus: getIsolationStatusProcedure,
  },
} as const;

export type Segment6Contract = typeof segment6Contract;
export type Segment6ContractInputs = InferContractRouterInputs<Segment6Contract>;
export type Segment6ContractOutputs =
  InferContractRouterOutputs<Segment6Contract>;

export const SEGMENT6_CONTRACT_VERSION =
  computeContractVersion(segment6Contract);

export const SEGMENT6_COMMON_SCHEMAS = {
  FrontGateFinding: { schema: FrontGateFindingSchema },
  FrontGateBlockedItem: { schema: FrontGateBlockedItemSchema },
  PushCodeInput: { schema: PushCodeInputSchema },
  PushCodeOutput: { schema: PushCodeOutputSchema },
  GithubProxyInput: { schema: GithubProxyInputSchema },
  GithubProxyOutput: { schema: GithubProxyOutputSchema },
  ResearchProxyInput: { schema: ResearchProxyInputSchema },
  ResearchProxyOutput: { schema: ResearchProxyOutputSchema },
  ListFrontGateBlockedInput: { schema: ListFrontGateBlockedInputSchema },
  ListFrontGateBlockedOutput: { schema: ListFrontGateBlockedOutputSchema },
  ApproveFrontGateBlockedInput: { schema: ApproveFrontGateBlockedInputSchema },
  ApproveFrontGateBlockedOutput: { schema: ApproveFrontGateBlockedOutputSchema },
  MachineIsolationStatus: { schema: MachineIsolationStatusSchema },
  GetIsolationStatusOutput: { schema: GetIsolationStatusOutputSchema },
  FrontGateChangedEvent: { schema: FrontGateChangedEventSchema },
  IsolationStatusChangedEvent: { schema: IsolationStatusChangedEventSchema },
} as const;
