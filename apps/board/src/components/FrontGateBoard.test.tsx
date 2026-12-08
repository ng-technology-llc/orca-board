// @vitest-environment happy-dom
import { Segment6BoardEventSchema, type ConversationEvent } from "@orca-board/contract";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it } from "vitest";
import { createBoardApiClient } from "../api-client.ts";
import { createBrowserCredentialStore } from "../auth.ts";
import type { ConversationStreamAdapter } from "../conversation-stream.ts";
import { BoardApp } from "./BoardApp.tsx";
import { QueueStream, createMemoryStorage } from "./board-seg3-test-fixture.ts";
import {
  ControllableFrontGateStream,
  FP_PRIVATE_WORD,
  XSS_LOCATION_PAYLOAD,
  createFakeFrontGateFetch,
  makeDefaultBlockedItems,
  makeFrontGateBoardSnapshot,
  makeIsolationStatus,
  type FakeFrontGateServerState,
} from "./front-gate-test-fixture.ts";

function setupFrontGateBoard(state: FakeFrontGateServerState, retryBaseMs = 25) {
  const storage = createMemoryStorage();
  const credentialStore = createBrowserCredentialStore(storage);
  credentialStore.write("tok-board-device");
  const eventStream = new ControllableFrontGateStream();
  const convStream = new QueueStream<ConversationEvent>();
  const apiBundle = createBoardApiClient({
    baseUrl: "http://127.0.0.1:47130",
    getToken: () => credentialStore.read(),
    fetch: createFakeFrontGateFetch(state),
  });
  const convAdapter: ConversationStreamAdapter = {
    subscribeConversation: (...args) =>
      Promise.resolve(convStream.toIterable(args[1].signal)),
  };
  render(
    <BoardApp
      apiBundle={apiBundle}
      eventStreamAdapter={eventStream.createAdapter()}
      conversationStreamAdapter={convAdapter}
      credentialStore={credentialStore}
      initialLocale="zh-CN"
      isolationRetryBaseMs={retryBaseMs}
      now={() => Date.parse("2026-12-07T10:10:00.000Z")}
      locationHistory={{
        location: { pathname: "/", search: "", hash: "" },
        history: { replaceState: () => undefined },
      }}
    />,
  );
  eventStream.streams[0]?.push(makeFrontGateBoardSnapshot());
  return { eventStream, storage };
}

afterEach(() => {
  cleanup();
});

it("renders persistent red isolation banner with bilingual i18n check descriptions and fail-closed unisolated badges", async () => {
  const user = userEvent.setup();
  const state: FakeFrontGateServerState = {
    blockedItems: [],
    isolationStatus: makeIsolationStatus("no_ai_account"),
    listCalls: [],
    isolationCalls: 0,
    approveCalls: [],
  };
  const { eventStream } = setupFrontGateBoard(state);

  await waitFor(() => {
    expect(screen.getByTestId("isolation-alert-banner").getAttribute("data-isolation-state")).toBe("no_ai_account");
  });
  const banner = screen.getByTestId("isolation-alert-banner");
  expect(banner.textContent).toContain("AI 够得着你的钥匙");
  expect(within(banner).queryByRole("button")).toBeNull();

  // Fail-closed badges: manual, degraded, and omitted isolationMode (m3:t4) are unisolated;
  // proven ai_account on m1 (m1:t5) and m2 (m2:t3) are isolated.
  expect(within(screen.getByTestId("agent-row-m1:t1")).getByTestId("agent-unisolated-badge").textContent).toBe("未隔离");
  expect(within(screen.getByTestId("agent-row-m1:t2")).getByTestId("agent-unisolated-badge").textContent).toBe("未隔离");
  expect(within(screen.getByTestId("agent-row-m3:t4")).getByTestId("agent-unisolated-badge").textContent).toBe("未隔离");
  expect(within(screen.getByTestId("agent-row-m1:t5")).queryByTestId("agent-unisolated-badge")).toBeNull();
  expect(within(screen.getByTestId("agent-row-m2:t3")).queryByTestId("agent-unisolated-badge")).toBeNull();

  await user.click(screen.getByTestId("agent-open-m3:t4"));
  expect(await screen.findByTestId("conversation-unisolated-badge")).toBeTruthy();

  state.isolationStatus = makeIsolationStatus("self_check_failed");
  eventStream.streams[0]?.push(
    Segment6BoardEventSchema.parse({
      kind: "isolation_status_changed",
      seq: 1,
      serverTime: "2026-12-07T10:10:05.000Z",
      overallState: "self_check_failed",
    }),
  );
  await waitFor(() => {
    expect(screen.getByTestId("isolation-failed-checks-list").textContent).toContain("AI 账号可访问你的家目录");
  });
  const checksEl = screen.getByTestId("isolation-failed-checks-list");
  expect(checksEl.textContent).toContain("端口 47130");
  expect(checksEl.textContent).not.toContain("owner_home_access");
  expect(within(screen.getByTestId("isolation-alert-banner")).queryByRole("button")).toBeNull();

  await user.click(screen.getByTestId("locale-toggle"));
  expect(screen.getByTestId("isolation-failed-checks-list").textContent).toContain("AI account can access your home directory");
  expect(screen.getByTestId("isolation-failed-checks-list").textContent).toContain("port 47130");

  state.isolationStatus = makeIsolationStatus("isolated");
  eventStream.streams[0]?.push(
    Segment6BoardEventSchema.parse({
      kind: "isolation_status_changed",
      seq: 1,
      serverTime: "2026-12-07T10:10:10.000Z",
      overallState: "isolated",
    }),
  );
  await waitFor(() => {
    expect(screen.queryByTestId("isolation-alert-banner")).toBeNull();
  });
});

it("stays fail-closed red with auto-retry on initial 503 and on SSE self_check_failed with 503 detail fetch", async () => {
  const state: FakeFrontGateServerState = {
    blockedItems: [],
    isolationStatus: makeIsolationStatus("isolated"),
    listCalls: [],
    isolationCalls: 0,
    approveCalls: [],
    isolationFailureStatus: 503,
  };
  const { eventStream } = setupFrontGateBoard(state, 20);

  await waitFor(() => {
    expect(state.isolationCalls).toBeGreaterThanOrEqual(2);
  });
  const initialBanner = screen.getByTestId("isolation-alert-banner");
  expect(initialBanner.getAttribute("data-isolation-state")).toBe("unverifiable");
  expect(initialBanner.textContent).toContain("隔离状态无法确认");
  expect(screen.getByTestId("isolation-retry-button")).toBeTruthy();

  // Recovery from initial 503 -> isolated hides banner automatically via retry
  state.isolationFailureStatus = null;
  await waitFor(() => {
    expect(screen.queryByTestId("isolation-alert-banner")).toBeNull();
  });

  // Transition from isolated -> SSE self_check_failed while detail endpoint returns 503
  state.isolationStatus = makeIsolationStatus("self_check_failed");
  state.isolationFailureStatus = 503;
  const callsBeforeSse = state.isolationCalls;
  eventStream.streams[0]?.push(
    Segment6BoardEventSchema.parse({
      kind: "isolation_status_changed",
      seq: 1,
      serverTime: "2026-12-07T10:10:20.000Z",
      overallState: "self_check_failed",
    }),
  );

  await waitFor(() => {
    expect(screen.getByTestId("isolation-alert-banner").getAttribute("data-isolation-state")).toBe("self_check_failed");
    expect(screen.getByTestId("isolation-refresh-failed-note").textContent).toContain("刷新隔离详情失败");
    expect(state.isolationCalls).toBeGreaterThanOrEqual(callsBeforeSse + 2);
  });

  // Once 503 clears, auto-retry loads full structured checks and clears error note
  state.isolationFailureStatus = null;
  await waitFor(() => {
    expect(screen.getByTestId("isolation-failed-checks-list").textContent).toContain("AI 账号可访问你的家目录");
    expect(screen.queryByTestId("isolation-refresh-failed-note")).toBeNull();
  });
});

it("omits approve buttons on secret and policy blocks, requires two-step confirmation with categories and locations, and prevents double clicks", async () => {
  const user = userEvent.setup();
  const approveGate = Promise.withResolvers<undefined>();
  const state: FakeFrontGateServerState = {
    blockedItems: makeDefaultBlockedItems(),
    isolationStatus: makeIsolationStatus("isolated"),
    listCalls: [], isolationCalls: 0, approveCalls: [],
    holdNextApprove: async () => { await approveGate.promise; },
  };
  const { storage } = setupFrontGateBoard(state);

  await waitFor(() => { expect(screen.getByTestId("nav-blocked-count").textContent).toBe("3 条"); });
  await user.click(screen.getByTestId("pending-blocked-bar-button"));
  await screen.findByTestId("blocked-list-view");

  expect(screen.queryByText(/全部放行|Approve all/iu)).toBeNull();
  expect(screen.getByTestId("blocked-privacy-notice").textContent).toContain("绝不显示被拦内容的原文");

  const secretCard = screen.getByTestId("blocked-card-fgb:secret000002");
  expect(within(secretCard).queryByTestId("blocked-approve-open-fgb:secret000002")).toBeNull();
  expect(within(secretCard).getByTestId("blocked-non-approvable-notice-fgb:secret000002").textContent).toContain("密钥类");
  expect(within(screen.getByTestId("blocked-card-fgb:policy000003")).queryByTestId("blocked-approve-open-fgb:policy000003")).toBeNull();

  const findingsList = within(screen.getByTestId("blocked-card-fgb:allowable001")).getByTestId("blocked-findings-fgb:allowable001");
  expect(findingsList.textContent).toContain(XSS_LOCATION_PAYLOAD);
  expect(findingsList.querySelector("img")).toBeNull();
  expect(findingsList.textContent).toContain("本机私人词");
  expect(findingsList.textContent).toContain("原话照搬");

  await user.click(screen.getByTestId("blocked-approve-open-fgb:allowable001"));
  const confirmPanel = screen.getByTestId("blocked-approve-confirm-panel-fgb:allowable001");
  expect(confirmPanel.textContent).toContain(FP_PRIVATE_WORD.slice(0, 12));
  expect(confirmPanel.textContent).toContain("本机私人词");
  expect(confirmPanel.textContent).toContain("commit:deadbeef:message");

  await user.click(screen.getByTestId("blocked-approve-cancel-fgb:allowable001"));
  expect(screen.queryByTestId("blocked-approve-confirm-panel-fgb:allowable001")).toBeNull();
  expect(state.approveCalls).toHaveLength(0);

  await user.click(screen.getByTestId("blocked-approve-open-fgb:allowable001"));
  const confirmBtn = screen.getByTestId("blocked-approve-confirm-fgb:allowable001");
  await user.click(confirmBtn);
  await user.click(confirmBtn);
  expect(confirmBtn.hasAttribute("disabled")).toBe(true);
  expect(state.approveCalls).toEqual([{ blockId: "fgb:allowable001", body: { expectedFingerprint: FP_PRIVATE_WORD } }]);

  approveGate.resolve(undefined);
  await waitFor(() => { expect(screen.getByTestId("blocked-feedback-banner").textContent).toContain("已放行这一次"); });
  expect(screen.queryByTestId("blocked-card-fgb:allowable001")).toBeNull();

  await user.click(screen.getByTestId("blocked-filter-all"));
  await screen.findByTestId("blocked-card-fgb:allowable001");
  expect(screen.getByTestId("blocked-status-note-fgb:allowable001").textContent).toContain("等待 AI 原样重发");
  expect(storage.getItem("orca-board.owner-token")).toBe("tok-board-device");

  await user.click(screen.getByTestId("locale-toggle"));
  expect(screen.getByText("Front-Gate Blocked Items")).toBeTruthy();
  expect(screen.getAllByText("Unisolated")).toHaveLength(3);
});

it("handles 403 board-device, 409 fingerprint mismatch, and SSE reconnect resync cleanly", async () => {
  const user = userEvent.setup();
  const state: FakeFrontGateServerState = {
    blockedItems: makeDefaultBlockedItems().slice(0, 1),
    isolationStatus: makeIsolationStatus("isolated"),
    listCalls: [],
    isolationCalls: 0,
    approveCalls: [],
    nextApproveError: {
      status: 403,
      code: "BOARD_DEVICE_CREDENTIAL_REQUIRED",
      data: { params: { procedure: "frontGate.approveBlocked" }, retryable: false, aiHint: "use_paired_board_device" },
    },
  };
  const { eventStream } = setupFrontGateBoard(state);

  await user.click(await screen.findByTestId("nav-blocked-button"));
  await screen.findByTestId("blocked-card-fgb:allowable001");
  await user.click(screen.getByTestId("blocked-approve-open-fgb:allowable001"));
  await user.click(screen.getByTestId("blocked-approve-confirm-fgb:allowable001"));
  await waitFor(() => {
    expect(screen.getByTestId("blocked-feedback-banner").textContent).toContain("orca open");
  });

  state.nextApproveError = {
    status: 409,
    code: "FRONT_GATE_FINGERPRINT_MISMATCH",
    data: { params: { blockId: "fgb:allowable001" }, retryable: false, aiHint: "refresh_front_gate_blocks" },
  };
  await user.click(screen.getByTestId("blocked-approve-confirm-fgb:allowable001"));
  await waitFor(() => {
    expect(screen.getByTestId("blocked-feedback-banner").textContent).toContain("指纹已变化");
  });

  const beforeCalls = state.listCalls.length;
  state.isolationStatus = makeIsolationStatus("no_ai_account");
  eventStream.streams[0]?.close();
  await waitFor(() => {
    expect(state.listCalls.length).toBeGreaterThan(beforeCalls);
    expect(screen.getByTestId("isolation-alert-banner")).toBeTruthy();
  });
});
