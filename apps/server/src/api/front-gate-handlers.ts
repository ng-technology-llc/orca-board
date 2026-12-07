import { ORPCError } from "@orpc/server";
import type { FrontGateServiceError } from "../service/front-gate/front-gate-types.ts";

function buildOrpcError(
  code: string,
  status: number,
  params: Readonly<Record<string, string | number | boolean>>,
  retryable: boolean,
  aiHint: string,
): ORPCError<string, unknown> {
  return new ORPCError(code, {
    status,
    message: code,
    data: { params, retryable, aiHint },
  });
}

export function throwFrontGateServiceError(err: FrontGateServiceError): never {
  switch (err.code) {
    case "FORBIDDEN":
      throw buildOrpcError(err.code, 403, { identity: err.identity, procedure: err.procedure }, false, "request_owner_action");
    case "OWNER_MACHINE_FORBIDDEN_FOR_ROLE":
      throw buildOrpcError(err.code, 403, { machineCode: err.machineCode }, false, "use_ai_account_machine");
    case "BOARD_DEVICE_CREDENTIAL_REQUIRED":
      throw buildOrpcError(err.code, 403, { procedure: err.procedure }, false, "use_paired_board_device");
    case "FRONT_GATE_BLOCK_NOT_FOUND":
      throw buildOrpcError(err.code, 404, { blockId: err.blockId }, false, "verify_front_gate_block_id");
    case "FRONT_GATE_APPROVAL_FORBIDDEN":
      throw buildOrpcError(err.code, 403, { blockId: err.blockId, reason: err.reason }, false, "fix_non_approvable_finding");
    case "FRONT_GATE_BLOCK_ALREADY_APPROVED":
      throw buildOrpcError(err.code, 409, { blockId: err.blockId }, false, "retry_outbound_after_approval");
    case "FRONT_GATE_FINGERPRINT_MISMATCH":
      throw buildOrpcError(err.code, 409, { blockId: err.blockId }, false, "refresh_front_gate_blocks");
    case "GITHUB_ACTION_NOT_ALLOWED":
      throw buildOrpcError(err.code, 403, { action: err.action }, false, "use_allowlisted_github_action");
    case "PROJECT_REPO_NOT_REGISTERED":
      throw buildOrpcError(err.code, 404, { projectId: err.projectId }, false, "verify_project_repo");
    case "MACHINE_UNREACHABLE":
      throw buildOrpcError(err.code, 503, { machineCode: err.machineCode }, true, "retry_with_backoff");
    case "FRONT_GATE_SCANNER_UNAVAILABLE":
      throw buildOrpcError(err.code, 503, { reason: err.reason }, true, "check_front_gate_scanner");
    case "FRONT_GATE_UPSTREAM_FAILED":
      throw buildOrpcError(err.code, 502, { channel: err.channel, reason: err.reason }, true, "retry_with_backoff");
  }
}
