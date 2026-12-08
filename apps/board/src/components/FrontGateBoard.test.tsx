// @vitest-environment happy-dom
import type { ConversationEvent } from "@orca-board/contract";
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
  type FakeFrontGateServerState,
} from "./front-gate-test-fixture.ts";

function setupFrontGateBoard(state: FakeFrontGateServerState) {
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

it("renders fail-closed unisolated badges in agent rows and conversation header without m1 hardcoding", async () => {
  const user = userEvent.setup();
  const state: FakeFrontGateServerState = {
    blockedItems: [],
    listCalls: [],
    approveCalls: [],
  };
  setupFrontGateBoard(state);

  await screen.findByTestId("project-list");

  // Fail-closed badges: manual (m1:t1), degraded (m1:t2), and omitted isolationMode on remote m3:t4 show 未隔离;
  // proven ai_account on m1 (m1:t5) and m2 (m2:t3) do NOT show 未隔离.
  expect(within(screen.getByTestId("agent-row-m1:t1")).getByTestId("agent-unisolated-badge").textContent).toBe("未隔离");
  expect(within(screen.getByTestId("agent-row-m1:t2")).getByTestId("agent-unisolated-badge").textContent).toBe("未隔离");
  expect(within(screen.getByTestId("agent-row-m3:t4")).getByTestId("agent-unisolated-badge").textContent).toBe("未隔离");
  expect(within(screen.getByTestId("agent-row-m1:t5")).queryByTestId("agent-unisolated-badge")).toBeNull();
  expect(within(screen.getByTestId("agent-row-m2:t3")).queryByTestId("agent-unisolated-badge")).toBeNull();

  await user.click(screen.getByTestId("agent-open-m3:t4"));
  expect(await screen.findByTestId("conversation-unisolated-badge")).toBeTruthy();
  await user.click(screen.getByTestId("locale-toggle"));
  expect(screen.getByTestId("conversation-unisolated-badge").textContent).toBe("Unisolated");
});

it("omits approve buttons on secret and policy blocks, requires two-step confirmation with categories and locations, and prevents double clicks", async () => {
  const user = userEvent.setup();
  const approveGate = Promise.withResolvers<undefined>();
  const state: FakeFrontGateServerState = {
    blockedItems: makeDefaultBlockedItems(),
    listCalls: [], approveCalls: [],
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
    listCalls: [],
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
  eventStream.streams[0]?.close();
  await waitFor(() => {
    expect(state.listCalls.length).toBeGreaterThan(beforeCalls);
  });
});
