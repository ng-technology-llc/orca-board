import {
  ApproveFrontGateBlockedOutputSchema,
  GetIsolationStatusOutputSchema,
  ListFrontGateBlockedOutputSchema,
  type FrontGateBlockId,
  type FrontGateBlockedItem,
  type FrontGateFingerprint,
  type GetIsolationStatusOutput,
  type ListFrontGateBlockedOutput,
} from "@orca-board/contract";
import {
  classifyApiError,
  type BoardApiClientBundle,
  type BoardApiErrorCode,
} from "./api-client.ts";
import type {
  FrontGateFeedbackNotice,
  FrontGateFilterStatus,
} from "./front-gate-store.ts";

export type SafeResult<T> =
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly code: BoardApiErrorCode };

export async function fetchBlockedSafe(
  apiBundle: BoardApiClientBundle,
  status: FrontGateFilterStatus,
): Promise<SafeResult<ListFrontGateBlockedOutput>> {
  try {
    const raw = await apiBundle.client.frontGate.listBlocked({
      status,
      limit: 100,
    });
    const parsed = ListFrontGateBlockedOutputSchema.safeParse(raw);
    return parsed.success
      ? { ok: true, data: parsed.data }
      : { ok: false, code: "INTERNAL_ERROR" };
  } catch (err: unknown) {
    return { ok: false, code: classifyApiError(err) };
  }
}

export async function fetchIsolationSafe(
  apiBundle: BoardApiClientBundle,
): Promise<SafeResult<GetIsolationStatusOutput>> {
  try {
    const raw = await apiBundle.client.frontGate.getIsolationStatus();
    const parsed = GetIsolationStatusOutputSchema.safeParse(raw);
    return parsed.success
      ? { ok: true, data: parsed.data }
      : { ok: false, code: "INTERNAL_ERROR" };
  } catch (err: unknown) {
    return { ok: false, code: classifyApiError(err) };
  }
}

export async function approveBlockedSafe(
  apiBundle: BoardApiClientBundle,
  blockId: FrontGateBlockId,
  expectedFingerprint: FrontGateFingerprint,
): Promise<SafeResult<FrontGateBlockedItem>> {
  try {
    const raw = await apiBundle.client.frontGate.approveBlocked({
      blockId,
      expectedFingerprint,
    });
    const parsed = ApproveFrontGateBlockedOutputSchema.safeParse(raw);
    return parsed.success
      ? { ok: true, data: parsed.data.item }
      : { ok: false, code: "INTERNAL_ERROR" };
  } catch (err: unknown) {
    return { ok: false, code: classifyApiError(err) };
  }
}

export function mapApproveErrorFeedback(
  blockId: FrontGateBlockId,
  code: BoardApiErrorCode,
): {
  readonly feedback: FrontGateFeedbackNotice;
  readonly refresh: boolean;
  readonly remove: boolean;
} {
  if (code === "BOARD_DEVICE_CREDENTIAL_REQUIRED") {
    return {
      feedback: { kind: "board_device_required", blockId },
      refresh: false,
      remove: false,
    };
  }
  if (code === "FRONT_GATE_APPROVAL_FORBIDDEN") {
    return {
      feedback: { kind: "approval_forbidden", blockId },
      refresh: true,
      remove: false,
    };
  }
  if (code === "FRONT_GATE_BLOCK_ALREADY_APPROVED") {
    return {
      feedback: { kind: "already_approved", blockId },
      refresh: true,
      remove: false,
    };
  }
  if (code === "FRONT_GATE_FINGERPRINT_MISMATCH") {
    return {
      feedback: { kind: "fingerprint_mismatch", blockId },
      refresh: true,
      remove: false,
    };
  }
  if (code === "FRONT_GATE_BLOCK_NOT_FOUND") {
    return {
      feedback: { kind: "not_found", blockId },
      refresh: true,
      remove: true,
    };
  }
  return {
    feedback: { kind: "error", blockId, errorCode: code },
    refresh: false,
    remove: false,
  };
}
