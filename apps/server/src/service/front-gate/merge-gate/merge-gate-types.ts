import type { MergeGateRequiredCheck } from "../../../adapters/config-schema.ts";

interface MergeGateApiRequest {
  readonly method: string;
  readonly path: string;
  readonly body?: unknown;
}

type MergeGateApiResponse =
  | {
      readonly kind: "response";
      readonly status: number;
      readonly headers: Readonly<Record<string, string>>;
      readonly body: unknown;
    }
  | {
      readonly kind: "network_error";
      readonly reason: string;
    };

export type MergeGateRunApi = (
  request: MergeGateApiRequest,
) => Promise<MergeGateApiResponse>;

interface FrontGatePushedCommitRecord {
  readonly sha: string;
  readonly allNoreply: boolean;
}

export interface FrontGatePushedCommitsReader {
  getPushedCommit(sha: string): FrontGatePushedCommitRecord | null;
}

export interface SealedTestSpec {
  readonly path: string;
  readonly mode: "100644";
  readonly blobOid: string;
  readonly sha256: string;
}

export interface InspectMergeGateInput {
  readonly runApi: MergeGateRunApi;
  readonly repo: string;
  readonly prNumber: number;
  readonly expectedCommitSha: string;
  readonly sealedTests: readonly SealedTestSpec[];
  readonly allowedPaths: readonly string[];
  readonly maxFiles: number;
  readonly requiredChecks: readonly MergeGateRequiredCheck[];
  readonly pushedCommits: FrontGatePushedCommitsReader;
}

export type MergeGateRejectCode =
  | "sealed_test_mismatch"
  | "out_of_scope_file"
  | "check_not_success"
  | "required_check_missing"
  | "check_incomplete"
  | "commit_not_front_gated"
  | "head_sha_mismatch"
  | "evidence_inconsistent"
  | "too_many_files"
  | "protected_path";

export type InspectMergeGateResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: MergeGateRejectCode;
      readonly detail: string;
      readonly transient?: true;
    };

export function rejectEvidence(
  code: MergeGateRejectCode,
  detail: string,
  transient?: boolean,
): {
  readonly ok: false;
  readonly code: MergeGateRejectCode;
  readonly detail: string;
  readonly transient?: true;
} {
  return transient === true ? { ok: false, code, detail, transient: true } : { ok: false, code, detail };
}
