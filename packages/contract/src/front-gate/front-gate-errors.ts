import type { ErrorMap } from "@orpc/contract";
import { z } from "zod";
import { ProjectIdSchema } from "../shared/identifiers.ts";
import {
  FrontGateBlockIdSchema,
  FrontGateChannelSchema,
} from "./front-gate-identifiers.ts";

export const SEGMENT6_ERROR_CODES = [
  "FRONT_GATE_BLOCK_NOT_FOUND",
  "FRONT_GATE_APPROVAL_FORBIDDEN",
  "FRONT_GATE_BLOCK_ALREADY_APPROVED",
  "FRONT_GATE_FINGERPRINT_MISMATCH",
  "GITHUB_ACTION_NOT_ALLOWED",
  "PROJECT_REPO_NOT_REGISTERED",
  "FRONT_GATE_SCANNER_UNAVAILABLE",
  "FRONT_GATE_UPSTREAM_FAILED",
] as const;
export type Segment6ErrorCode = (typeof SEGMENT6_ERROR_CODES)[number];

export const SEGMENT6_AI_HINT_CODES = [
  "verify_front_gate_block_id",
  "fix_non_approvable_finding",
  "retry_outbound_after_approval",
  "refresh_front_gate_blocks",
  "use_allowlisted_github_action",
  "verify_project_repo",
  "check_front_gate_scanner",
] as const;
export type Segment6AiHintCode = (typeof SEGMENT6_AI_HINT_CODES)[number];

export const SEGMENT6_ERROR_MESSAGE_I18N_KEYS = {
  FRONT_GATE_BLOCK_NOT_FOUND: "errors.message.front_gate_block_not_found",
  FRONT_GATE_APPROVAL_FORBIDDEN: "errors.message.front_gate_approval_forbidden",
  FRONT_GATE_BLOCK_ALREADY_APPROVED:
    "errors.message.front_gate_block_already_approved",
  FRONT_GATE_FINGERPRINT_MISMATCH:
    "errors.message.front_gate_fingerprint_mismatch",
  GITHUB_ACTION_NOT_ALLOWED: "errors.message.github_action_not_allowed",
  PROJECT_REPO_NOT_REGISTERED: "errors.message.project_repo_not_registered",
  FRONT_GATE_SCANNER_UNAVAILABLE:
    "errors.message.front_gate_scanner_unavailable",
  FRONT_GATE_UPSTREAM_FAILED: "errors.message.front_gate_upstream_failed",
} as const satisfies Readonly<
  Record<Segment6ErrorCode, `errors.message.${string}`>
>;

export const SEGMENT6_AI_HINT_I18N_KEYS = {
  verify_front_gate_block_id: "errors.hint.verify_front_gate_block_id",
  fix_non_approvable_finding: "errors.hint.fix_non_approvable_finding",
  retry_outbound_after_approval: "errors.hint.retry_outbound_after_approval",
  refresh_front_gate_blocks: "errors.hint.refresh_front_gate_blocks",
  use_allowlisted_github_action: "errors.hint.use_allowlisted_github_action",
  verify_project_repo: "errors.hint.verify_project_repo",
  check_front_gate_scanner: "errors.hint.check_front_gate_scanner",
} as const satisfies Readonly<
  Record<Segment6AiHintCode, `errors.hint.${string}`>
>;

export const SEGMENT6_ERROR_EXIT_CATEGORIES = {
  FRONT_GATE_BLOCK_NOT_FOUND: "error",
  FRONT_GATE_APPROVAL_FORBIDDEN: "auth",
  FRONT_GATE_BLOCK_ALREADY_APPROVED: "error",
  FRONT_GATE_FINGERPRINT_MISMATCH: "error",
  GITHUB_ACTION_NOT_ALLOWED: "auth",
  PROJECT_REPO_NOT_REGISTERED: "error",
  FRONT_GATE_SCANNER_UNAVAILABLE: "backend_unavailable",
  FRONT_GATE_UPSTREAM_FAILED: "backend_error",
} as const;

export const FrontGateBlockNotFoundErrorDataSchema = z.strictObject({
  params: z.strictObject({ blockId: FrontGateBlockIdSchema }),
  retryable: z.literal(false),
  aiHint: z.literal("verify_front_gate_block_id"),
});

export const FRONT_GATE_BLOCK_NOT_FOUND_ERROR = {
  FRONT_GATE_BLOCK_NOT_FOUND: {
    status: 404,
    message: "FRONT_GATE_BLOCK_NOT_FOUND",
    data: FrontGateBlockNotFoundErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const FrontGateApprovalForbiddenErrorDataSchema = z.strictObject({
  params: z.strictObject({
    blockId: FrontGateBlockIdSchema,
    reason: z.string().min(1).max(120),
  }),
  retryable: z.literal(false),
  aiHint: z.literal("fix_non_approvable_finding"),
});

export const FRONT_GATE_APPROVAL_FORBIDDEN_ERROR = {
  FRONT_GATE_APPROVAL_FORBIDDEN: {
    status: 403,
    message: "FRONT_GATE_APPROVAL_FORBIDDEN",
    data: FrontGateApprovalForbiddenErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const FrontGateBlockAlreadyApprovedErrorDataSchema = z.strictObject({
  params: z.strictObject({ blockId: FrontGateBlockIdSchema }),
  retryable: z.literal(false),
  aiHint: z.literal("retry_outbound_after_approval"),
});

export const FRONT_GATE_BLOCK_ALREADY_APPROVED_ERROR = {
  FRONT_GATE_BLOCK_ALREADY_APPROVED: {
    status: 409,
    message: "FRONT_GATE_BLOCK_ALREADY_APPROVED",
    data: FrontGateBlockAlreadyApprovedErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const FrontGateFingerprintMismatchErrorDataSchema = z.strictObject({
  params: z.strictObject({ blockId: FrontGateBlockIdSchema }),
  retryable: z.literal(false),
  aiHint: z.literal("refresh_front_gate_blocks"),
});

export const FRONT_GATE_FINGERPRINT_MISMATCH_ERROR = {
  FRONT_GATE_FINGERPRINT_MISMATCH: {
    status: 409,
    message: "FRONT_GATE_FINGERPRINT_MISMATCH",
    data: FrontGateFingerprintMismatchErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const GithubActionNotAllowedErrorDataSchema = z.strictObject({
  params: z.strictObject({ action: z.string().min(1).max(120) }),
  retryable: z.literal(false),
  aiHint: z.literal("use_allowlisted_github_action"),
});

export const GITHUB_ACTION_NOT_ALLOWED_ERROR = {
  GITHUB_ACTION_NOT_ALLOWED: {
    status: 403,
    message: "GITHUB_ACTION_NOT_ALLOWED",
    data: GithubActionNotAllowedErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const ProjectRepoNotRegisteredErrorDataSchema = z.strictObject({
  params: z.strictObject({ projectId: ProjectIdSchema }),
  retryable: z.literal(false),
  aiHint: z.literal("verify_project_repo"),
});

export const PROJECT_REPO_NOT_REGISTERED_ERROR = {
  PROJECT_REPO_NOT_REGISTERED: {
    status: 404,
    message: "PROJECT_REPO_NOT_REGISTERED",
    data: ProjectRepoNotRegisteredErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const FrontGateScannerUnavailableErrorDataSchema = z.strictObject({
  params: z.strictObject({ reason: z.string().min(1).max(200) }),
  retryable: z.literal(true),
  aiHint: z.literal("check_front_gate_scanner"),
});

export const FRONT_GATE_SCANNER_UNAVAILABLE_ERROR = {
  FRONT_GATE_SCANNER_UNAVAILABLE: {
    status: 503,
    message: "FRONT_GATE_SCANNER_UNAVAILABLE",
    data: FrontGateScannerUnavailableErrorDataSchema,
  },
} as const satisfies ErrorMap;

export const FrontGateUpstreamFailedErrorDataSchema = z.strictObject({
  params: z.strictObject({
    channel: FrontGateChannelSchema,
    reason: z.string().min(1).max(200),
  }),
  retryable: z.literal(true),
  aiHint: z.literal("retry_with_backoff"),
});

export const FRONT_GATE_UPSTREAM_FAILED_ERROR = {
  FRONT_GATE_UPSTREAM_FAILED: {
    status: 502,
    message: "FRONT_GATE_UPSTREAM_FAILED",
    data: FrontGateUpstreamFailedErrorDataSchema,
  },
} as const satisfies ErrorMap;
