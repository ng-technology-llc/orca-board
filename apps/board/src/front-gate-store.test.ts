import {
  FRONT_GATE_FINDING_CATEGORIES,
  FrontGateBlockedItemSchema,
  GetIsolationStatusOutputSchema,
  ISOLATION_CHECK_CODES,
  ISOLATION_CREDENTIAL_SOURCES,
  ISOLATION_NETWORK_FAMILIES,
  ListFrontGateBlockedOutputSchema,
  Segment6BoardEventSchema,
  type AgentSummary,
} from "@orca-board/contract";
import { expect, it } from "vitest";
import { createBoardStore } from "./board-store.ts";
import {
  formatFindingCategoryLabel,
  formatIsolationCheckCode,
  formatIsolationCheckFailure,
  isAgentUnisolated,
  isBlockedItemApprovable,
} from "./front-gate-labels.ts";
import { createFrontGateStore } from "./front-gate-store.ts";

const FP_A = "a".repeat(64);
const FP_B = "b".repeat(64);

function makeBlockedItem(overrides: {
  readonly id: string;
  readonly allowable: boolean;
  readonly category: "secret" | "private_word" | "git_protected_branch";
  readonly status?: "pending" | "approved" | "consumed";
}) {
  const status = overrides.status ?? "pending";
  return FrontGateBlockedItemSchema.parse({
    id: overrides.id,
    createdAt: "2026-12-07T10:00:00.000Z",
    status,
    channel: "github_write",
    action: "issue_comment",
    projectId: "repo:1111111111111111",
    actorKind: "role",
    actorLabel: "worker-1",
    targetSummary: "acme/alpha#98",
    contentFingerprint: overrides.allowable ? FP_A : FP_B,
    allowable: overrides.allowable,
    findings: [
      { category: overrides.category, location: "body:line 3", allowable: overrides.allowable },
    ],
    approvedAt: status === "pending" ? null : "2026-12-07T10:01:00.000Z",
    approvedBy: status === "pending" ? null : "owner",
    consumedAt: status === "consumed" ? "2026-12-07T10:02:00.000Z" : null,
  });
}

it("tracks blocked items, double-approval guard, filter updates, and isolation status in FrontGateStore", () => {
  const store = createFrontGateStore();
  const allowableItem = makeBlockedItem({ id: "fgb:allowable01", allowable: true, category: "private_word" });
  const secretItem = makeBlockedItem({ id: "fgb:secret00001", allowable: false, category: "secret" });
  const approvedCopy = makeBlockedItem({ id: "fgb:allowable01", allowable: true, category: "private_word", status: "approved" });

  store.replaceBlockedList(ListFrontGateBlockedOutputSchema.parse({
    serverTime: "2026-12-07T10:05:00.000Z", pendingCount: 2, items: [allowableItem, secretItem],
  }));
  expect(store.getSnapshot().pendingCount).toBe(2);
  expect(store.beginApproving(allowableItem.id)).toBe(true);
  expect(store.beginApproving(allowableItem.id)).toBe(false);
  store.finishApproving(allowableItem.id);

  store.applyApprovedItem(approvedCopy);
  expect(store.getSnapshot().pendingCount).toBe(1);
  expect(store.getSnapshot().items.map((item) => item.id)).toEqual(["fgb:secret00001"]);

  store.setFilterStatus("all");
  store.replaceBlockedList(ListFrontGateBlockedOutputSchema.parse({
    serverTime: "2026-12-07T10:06:00.000Z", pendingCount: 1, items: [allowableItem, secretItem],
  }));
  store.applyApprovedItem(approvedCopy);
  expect(store.getSnapshot().items.find((i) => i.id === "fgb:allowable01")?.status).toBe("approved");

  store.applyIsolationHint("self_check_failed");
  expect(store.getSnapshot().isolationHintState).toBe("self_check_failed");

  store.replaceIsolationStatus(GetIsolationStatusOutputSchema.parse({
    serverTime: "2026-12-07T10:06:00.000Z", overallState: "self_check_failed",
    machines: [{
      machineCode: "m2", machineLabel: "orca-ai", state: "self_check_failed",
      checkedAt: "2026-12-07T10:05:00.000Z",
      failedChecks: [{ checkCode: "owner_home_access" }],
      dispatchHalted: true,
    }],
  }));
  expect(store.getSnapshot().isolationStatus?.overallState).toBe("self_check_failed");
  expect(store.getSnapshot().isolationHintState).toBeNull();

  store.clearAll();
  expect(store.getSnapshot().items).toEqual([]);
  expect(store.getSnapshot().isolationStatus).toBeNull();
});

it("applies front_gate_changed and isolation_status_changed SSE events in BoardStore and retains overallState hint", () => {
  const boardStore = createBoardStore();
  boardStore.applyEvent(
    Segment6BoardEventSchema.parse({
      kind: "snapshot",
      seq: 3,
      serverTime: "2026-12-07T10:00:00.000Z",
      reason: "initial",
      projects: [],
    }),
  );
  const fgRes = boardStore.applyEvent(
    Segment6BoardEventSchema.parse({
      kind: "front_gate_changed",
      seq: 3,
      serverTime: "2026-12-07T10:00:01.000Z",
      pendingCount: 4,
      changeKind: "blocked",
      blockId: "fgb:block000001",
    }),
  );
  expect(fgRes).toBe("applied");
  expect(boardStore.getSnapshot().lastAppliedDurableSeq).toBe(3);
  expect(boardStore.getSnapshot().hintPendingBlockedCount).toBe(4);
  expect(boardStore.getSnapshot().frontGateSyncTrigger).toBe(1);

  const isoRes = boardStore.applyEvent(
    Segment6BoardEventSchema.parse({
      kind: "isolation_status_changed",
      seq: 3,
      serverTime: "2026-12-07T10:00:02.000Z",
      overallState: "self_check_failed",
    }),
  );
  expect(isoRes).toBe("applied");
  expect(boardStore.getSnapshot().lastAppliedDurableSeq).toBe(3);
  expect(boardStore.getSnapshot().isolationSyncTrigger).toBe(1);
  expect(boardStore.getSnapshot().isolationHint).toEqual({
    seq: 1,
    state: "self_check_failed",
  });
});

it("formats all finding categories and isolation check codes bilingually", () => {
  for (const category of FRONT_GATE_FINDING_CATEGORIES) {
    expect(formatFindingCategoryLabel("zh-CN", category).length).toBeGreaterThan(0);
    expect(formatFindingCategoryLabel("en", category).length).toBeGreaterThan(0);
  }
  for (const code of ISOLATION_CHECK_CODES) {
    const zh = formatIsolationCheckCode("zh-CN", code);
    const en = formatIsolationCheckCode("en", code);
    expect(zh.length).toBeGreaterThan(0);
    expect(en.length).toBeGreaterThan(0);
    expect(zh).not.toBe(code);
  }
  for (const credentialSource of ISOLATION_CREDENTIAL_SOURCES) {
    expect(formatIsolationCheckFailure("zh-CN", { checkCode: "ai_account_write_credentials", params: { credentialSource } })).toContain("AI 账号");
    expect(formatIsolationCheckFailure("en", { checkCode: "ai_account_write_credentials", params: { credentialSource } })).toContain("AI account");
  }
  for (const networkFamily of ISOLATION_NETWORK_FAMILIES) {
    expect(formatIsolationCheckFailure("zh-CN", { checkCode: "loopback_firewall_bypass", params: { port: 47130, networkFamily } })).toContain("端口 47130");
  }
  expect(formatIsolationCheckFailure("zh-CN", { checkCode: "abstract_unix_socket_exposed", params: { socketCount: 2 } })).toContain("2 个抽象 socket");
  expect(formatIsolationCheckFailure("en", { checkCode: "abstract_unix_socket_exposed", params: { socketCount: 1 } })).toContain("1 abstract socket");
});

it("classifies blocked item approvability and enforces fail-closed agent isolation", () => {
  expect(isBlockedItemApprovable(makeBlockedItem({ id: "fgb:sec12345", allowable: false, category: "secret" }))).toBe(false);
  expect(isBlockedItemApprovable(makeBlockedItem({ id: "fgb:pol12345", allowable: false, category: "git_protected_branch" }))).toBe(false);
  expect(isBlockedItemApprovable(makeBlockedItem({ id: "fgb:ok123456", allowable: true, category: "private_word" }))).toBe(true);
  expect(isBlockedItemApprovable(makeBlockedItem({ id: "fgb:done1234", allowable: true, category: "private_word", status: "approved" }))).toBe(false);

  const baseAgent: AgentSummary = {
    id: "m3:t4",
    terminalId: "m3:t4",
    machineCode: "m3",
    machineLabel: "worker-box",
    projectId: "repo:1111111111111111",
    name: "manual-remote",
    provider: "claude_code",
    status: "working",
    waitingKind: null,
    statusSince: "2026-12-07T10:00:00.000Z",
    activity: null,
    turnSeq: 1,
  };
  expect(isAgentUnisolated({ ...baseAgent, isolationMode: "ai_account" })).toBe(false);
  expect(isAgentUnisolated({ ...baseAgent, machineCode: "m1", id: "m1:t9", terminalId: "m1:t9", isolationMode: "ai_account" })).toBe(false);
  expect(isAgentUnisolated(baseAgent)).toBe(true);
  expect(isAgentUnisolated({ ...baseAgent, isolationMode: "owner_account_manual" })).toBe(true);
  expect(isAgentUnisolated({ ...baseAgent, isolationMode: "owner_account_degraded" })).toBe(true);
});
