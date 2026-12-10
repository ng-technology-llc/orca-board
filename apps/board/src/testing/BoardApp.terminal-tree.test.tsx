// @vitest-environment happy-dom
import {
  BoardEventSchema,
  type ConversationEvent,
  type Segment3BoardEvent,
} from "@orca-board/contract";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it } from "vitest";
import type { EventStreamAdapter } from "../agents/event-stream.ts";
import { BoardApp } from "../BoardApp.tsx";
import { createOwnerSendClient } from "../conversation/composer/owner-send-client.ts";
import type { ConversationStreamAdapter } from "../conversation/session/conversation-stream.ts";
import { createBrowserCredentialStore } from "../pairing/auth.ts";
import { createBoardApiClient } from "../shared/api-client.ts";
import {
  QueueStream,
  createFakeSeg3Fetch,
  createMemoryStorage,
  type FakeSeg3State,
} from "./board-conversation-test-fixture.ts";

function makeTreeSnapshot(): Segment3BoardEvent {
  return BoardEventSchema.parse({
    kind: "snapshot",
    reason: "initial",
    seq: 1,
    serverTime: "2026-12-09T10:10:00.000Z",
    projects: [
      {
        kind: "local",
        id: "local:m1:aaaaaaaaaaaaaaaa",
        machineCode: "m1",
        name: "demo-tree",
        agents: [
          {
            id: "m1:t1",
            terminalId: "m1:t1",
            machineCode: "m1",
            machineLabel: null,
            projectId: "local:m1:aaaaaaaaaaaaaaaa",
            name: "child-claude",
            provider: "claude_code",
            status: "new_reply",
            waitingKind: null,
            statusSince: "2026-12-09T10:00:00.000Z",
            activity: "Ready",
            turnSeq: 2,
            conversationSeq: 2,
            parentTerminalId: "m1:t9",
            roleLabel: "worker",
            groupLabel: "squad-1",
          },
        ],
        terminals: [
          {
            id: "m1:t9",
            machineCode: "m1",
            machineLabel: null,
            projectId: "local:m1:aaaaaaaaaaaaaaaa",
            name: "dev-shell",
            command: "htop",
            title: "dev-shell",
            startedAt: "2026-12-09T09:50:00.000Z",
            parentTerminalId: null,
            roleLabel: "runner",
            groupLabel: null,
          },
        ],
      },
    ],
  });
}

function setupTreeBoard(fakeState: FakeSeg3State): void {
  const credentialStore = createBrowserCredentialStore(createMemoryStorage());
  credentialStore.write("tok-owner");
  const boardStream = new QueueStream<Segment3BoardEvent>();
  const convStream = new QueueStream<ConversationEvent>();
  const fakeFetch = createFakeSeg3Fetch(fakeState, convStream);
  const apiBundle = createBoardApiClient({
    baseUrl: "http://127.0.0.1:47130",
    getToken: () => credentialStore.read(),
    fetch: fakeFetch,
  });
  const ownerSendClient = createOwnerSendClient({
    baseUrl: "http://127.0.0.1:47130",
    getToken: () => credentialStore.read(),
    fetch: fakeFetch,
  });
  const eventAdapter: EventStreamAdapter = {
    subscribeEvents: (...args) => Promise.resolve(boardStream.toIterable(args[1].signal)),
  };
  const convAdapter: ConversationStreamAdapter = {
    subscribeConversation: (...args) => Promise.resolve(convStream.toIterable(args[1].signal)),
  };
  render(
    <BoardApp
      apiBundle={apiBundle}
      ownerSendClient={ownerSendClient}
      eventStreamAdapter={eventAdapter}
      conversationStreamAdapter={convAdapter}
      credentialStore={credentialStore}
      initialLocale="zh-CN"
      now={() => Date.parse("2026-12-09T10:10:00.000Z")}
      locationHistory={{
        location: { pathname: "/", search: "", hash: "" },
        history: { replaceState: () => undefined },
      }}
    />,
  );
  boardStream.push(makeTreeSnapshot());
}

afterEach(() => {
  cleanup();
});

it("clicks nested AI row to open conversation and hosting plain terminal row to open screen with selected styling", async () => {
  const user = userEvent.setup();
  const fakeState: FakeSeg3State = { sendAttempts: 0, interruptCalls: 0, markReadCalls: 0, uploadedImages: 0 };
  setupTreeBoard(fakeState);

  await waitFor(() => {
    expect(screen.getByTestId("plain-terminal-row-m1:t9")).toBeTruthy();
    expect(screen.getByTestId("agent-row-m1:t1")).toBeTruthy();
  });

  await user.click(screen.getByTestId("agent-open-m1:t1"));
  await waitFor(() => {
    expect(screen.getByText("All done!")).toBeTruthy();
  });
  expect(screen.getByTestId("agent-row-m1:t1").className).toContain("agent-row-item--selected");

  await user.click(screen.getByRole("button", { name: "查看终端 dev-shell 的画面" }));
  await waitFor(() => {
    expect(screen.getByTestId("terminal-screen-content").textContent).toContain("101 dev htop");
  });
  expect(
    screen.getByRole("button", { name: "查看终端 dev-shell 的画面" }).className,
  ).toContain("plain-terminal-row--selected");
  expect(screen.getByTestId("agent-row-m1:t1").className).not.toContain("agent-row-item--selected");
});
