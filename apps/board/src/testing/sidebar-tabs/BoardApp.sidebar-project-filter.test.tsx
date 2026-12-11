// @vitest-environment happy-dom
import {
  OTHER_PROJECT_ID,
  Segment3BoardEventSchema,
  type ConversationEvent,
  type Segment3BoardEvent,
} from "@orca-board/contract";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import type { EventStreamAdapter } from "../../agents/event-stream.ts";
import { BoardApp } from "../../BoardApp.tsx";
import type { ConversationStreamAdapter } from "../../conversation/session/conversation-stream.ts";
import { createBrowserCredentialStore } from "../../pairing/auth.ts";
import { createBoardApiClient } from "../../shared/api-client.ts";
import {
  QueueStream,
  createFakeSeg3Fetch,
  createMemoryStorage,
} from "../conversation/board-conversation-test-fixture.ts";
import {
  ALPHA,
  ALPHA_ID,
  BETA,
  BETA_ID,
  GAMMA,
  GAMMA_ID,
  OPEN_AGENT,
  OTHER_NAME,
  chooseFilter,
  openIssuesPage,
  selectedTreeItem,
  setViewportWidth,
} from "./sidebar-issues-test-fixture.tsx";

function makeAgent(id: string, projectId: string, name: string) {
  return {
    id, terminalId: id, machineCode: "m1", machineLabel: null, projectId, name,
    parentTerminalId: null, roleLabel: null, groupLabel: null, provider: "claude_code",
    status: "idle", waitingKind: null, statusSince: "2026-12-07T10:05:00.000Z", activity: "Ready", turnSeq: 1,
  };
}

function makeSnapshot(seq: number, includeBeta: boolean): Segment3BoardEvent {
  const projects = [
    {
      kind: "remote_repo", id: ALPHA_ID, machineCode: null, name: ALPHA,
      agents: [makeAgent(OPEN_AGENT, ALPHA_ID, "alpha-two")], terminals: [],
    },
    ...(includeBeta
      ? [{ kind: "remote_repo", id: BETA_ID, machineCode: null, name: BETA, agents: [makeAgent("m1:t4", BETA_ID, "beta-one")], terminals: [] }]
      : []),
    { kind: "local", id: GAMMA_ID, machineCode: "m1", name: GAMMA, agents: [makeAgent("m1:t5", GAMMA_ID, "gamma-one")], terminals: [] },
    { kind: "other", id: OTHER_PROJECT_ID, machineCode: null, name: OTHER_NAME, agents: [makeAgent("m1:t6", OTHER_PROJECT_ID, "other-one")], terminals: [] },
  ];
  return Segment3BoardEventSchema.parse({
    kind: "snapshot", seq, serverTime: "2026-12-07T10:10:00.000Z", reason: "initial", projects,
  });
}

afterEach(() => {
  cleanup();
  setViewportWidth(1024);
});

it("passes null as selectedProjectId to the issues page when the selected remote_repo disappears from snapshots", async () => {
  setViewportWidth(1280);
  const user = userEvent.setup();
  const credentialStore = createBrowserCredentialStore(createMemoryStorage());
  credentialStore.write("tok-owner");
  const boardStream = new QueueStream<Segment3BoardEvent>();
  const convStream = new QueueStream<ConversationEvent>();
  const apiBundle = createBoardApiClient({
    baseUrl: "http://127.0.0.1:47130",
    getToken: () => credentialStore.read(),
    fetch: createFakeSeg3Fetch({ sendAttempts: 0, interruptCalls: 0, markReadCalls: 0, uploadedImages: 0 }, convStream),
  });
  const eventAdapter: EventStreamAdapter = { subscribeEvents: (...args) => Promise.resolve(boardStream.toIterable(args[1].signal)) };
  const convAdapter: ConversationStreamAdapter = { subscribeConversation: (...args) => Promise.resolve(convStream.toIterable(args[1].signal)) };
  render(
    <BoardApp
      apiBundle={apiBundle} eventStreamAdapter={eventAdapter} conversationStreamAdapter={convAdapter}
      credentialStore={credentialStore} initialLocale="zh-CN" onReload={vi.fn()}
      now={() => Date.parse("2026-12-07T10:10:00.000Z")}
      locationHistory={{ location: { pathname: "/", search: "", hash: "" }, history: { replaceState: () => undefined } }}
    />,
  );
  boardStream.push(makeSnapshot(1, true));
  const list = await screen.findByTestId("project-list");
  await user.click(await within(list).findByTestId(`agent-open-${OPEN_AGENT}`));
  const sidebar = await waitFor(() => {
    const found = document.querySelector<HTMLElement>("aside.board-sidebar");
    if (found === null) throw new Error("no left column yet");
    expect(selectedTreeItem(found)).toBe(OPEN_AGENT);
    return found;
  });

  const page = await openIssuesPage(user, sidebar);
  expect(page.getAttribute("data-selected-project-id")).toBe("");

  await chooseFilter(user, page, BETA);
  expect(page.getAttribute("data-selected-project-id")).toBe(BETA_ID);
  const select = within(page).getByTestId("sidebar-project-filter");
  expect(select instanceof HTMLSelectElement ? select.value : null).toBe(BETA_ID);

  boardStream.push(makeSnapshot(2, false));
  await waitFor(() => {
    expect(select instanceof HTMLSelectElement ? select.value : null).toBe("");
    expect(page.getAttribute("data-selected-project-id")).toBe("");
  });
});
