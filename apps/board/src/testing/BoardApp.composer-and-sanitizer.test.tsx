// @vitest-environment happy-dom
import type { ConversationEvent, Segment3BoardEvent } from "@orca-board/contract";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it } from "vitest";
import { createBoardApiClient } from "../shared/api-client.ts";
import { createBrowserCredentialStore } from "../pairing/auth.ts";
import type { ConversationStreamAdapter } from "../conversation/session/conversation-stream.ts";
import type { EventStreamAdapter } from "../agents/event-stream.ts";
import { createOwnerSendClient } from "../conversation/composer/owner-send-client.ts";
import { BoardApp } from "../BoardApp.tsx";
import {
  QueueStream,
  createFakeSeg3Fetch,
  createMemoryStorage,
  makeSeg3BoardSnapshot,
  type FakeSeg3State,
} from "./board-conversation-test-fixture.ts";

function setupBoardForFixes(fakeState: FakeSeg3State) {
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
      now={() => Date.parse("2026-12-07T10:10:00.000Z")}
      locationHistory={{
        location: { pathname: "/", search: "", hash: "" },
        history: { replaceState: () => undefined },
      }}
    />,
  );
  boardStream.push(makeSeg3BoardSnapshot());
  return { boardStream, convStream };
}

afterEach(() => {
  cleanup();
});

it("blocks sending when an image upload failed and lets the owner retry uploading the preserved file", async () => {
  const user = userEvent.setup();
  const sendPayloads: unknown[] = [];
  const fakeState: FakeSeg3State = {
    sendAttempts: 1,
    interruptCalls: 0,
    markReadCalls: 0,
    uploadedImages: 0,
    failNextUploads: 1,
    sendPayloads,
  };
  setupBoardForFixes(fakeState);

  await waitFor(() => {
    expect(screen.getByTestId("agent-open-m1:t1")).toBeTruthy();
  });
  await user.click(screen.getByTestId("agent-open-m1:t1"));
  await waitFor(() => {
    expect(screen.getByText("All done!")).toBeTruthy();
  });

  await user.type(screen.getByTestId("composer-textarea"), "Look at this");
  const pngFile = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "retry.png", {
    type: "image/png",
  });
  fireEvent.change(screen.getByTestId("composer-image-input"), {
    target: { files: [pngFile] },
  });

  await waitFor(() => {
    expect(screen.getByText("上传失败")).toBeTruthy();
  });
  expect(screen.getByTestId("composer-send-button").hasAttribute("disabled")).toBe(true);

  await user.click(screen.getByTestId("composer-image-retry-img-1"));
  await waitFor(() => {
    expect(fakeState.uploadedImages).toBe(2);
    expect(screen.getByText("retry.png")).toBeTruthy();
  });
  expect(screen.getByTestId("composer-send-button").hasAttribute("disabled")).toBe(false);

  await user.click(screen.getByTestId("composer-send-button"));
  await waitFor(() => {
    expect(sendPayloads).toHaveLength(1);
  });
  expect(sendPayloads[0]).toMatchObject({
    text: "Look at this",
    imageIds: ["img:1122334455667788"],
  });
});

it("keeps batch validation error visible when a later valid image is selected in the same batch", async () => {
  const user = userEvent.setup();
  const fakeState: FakeSeg3State = {
    sendAttempts: 0,
    interruptCalls: 0,
    markReadCalls: 0,
    uploadedImages: 0,
  };
  setupBoardForFixes(fakeState);

  await waitFor(() => {
    expect(screen.getByTestId("agent-open-m1:t1")).toBeTruthy();
  });
  await user.click(screen.getByTestId("agent-open-m1:t1"));
  await waitFor(() => {
    expect(screen.getByText("All done!")).toBeTruthy();
  });

  const invalidFile = new File(["plain"], "notes.txt", { type: "text/plain" });
  const validFile = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "ok.png", {
    type: "image/png",
  });
  fireEvent.change(screen.getByTestId("composer-image-input"), {
    target: { files: [invalidFile, validFile] },
  });

  await waitFor(() => {
    expect(fakeState.uploadedImages).toBe(1);
    expect(screen.getByText("ok.png")).toBeTruthy();
  });
  expect(screen.getByTestId("composer-error").textContent).toContain("PNG");
});

it("allows retrying image-only upload on 503 TERMINAL_NOT_READY via banner retry button", async () => {
  const user = userEvent.setup();
  const fakeState: FakeSeg3State = {
    sendAttempts: 1,
    interruptCalls: 0,
    markReadCalls: 0,
    uploadedImages: 0,
    failNextUploads: 1,
  };
  setupBoardForFixes(fakeState);

  await waitFor(() => {
    expect(screen.getByTestId("agent-open-m1:t1")).toBeTruthy();
  });
  await user.click(screen.getByTestId("agent-open-m1:t1"));
  await waitFor(() => {
    expect(screen.getByText("All done!")).toBeTruthy();
  });

  const pngFile = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], "only.png", {
    type: "image/png",
  });
  fireEvent.change(screen.getByTestId("composer-image-input"), {
    target: { files: [pngFile] },
  });

  await waitFor(() => {
    expect(screen.getByTestId("composer-retry-upload-button")).toBeTruthy();
  });
  expect(screen.getByTestId("composer-retry-upload-button").hasAttribute("disabled")).toBe(false);
  expect(screen.getByTestId("composer-send-button").hasAttribute("disabled")).toBe(true);

  await user.click(screen.getByTestId("composer-retry-upload-button"));
  await waitFor(() => {
    expect(fakeState.uploadedImages).toBe(2);
    expect(screen.getByText("only.png")).toBeTruthy();
  });
  expect(screen.getByTestId("composer-send-button").hasAttribute("disabled")).toBe(false);
});

it("sanitizes ANSI escapes, C0/C1 controls, BiDi overrides, and bare CR progress frames in TerminalScreenView", async () => {
  const user = userEvent.setup();
  const dirtyScreen = [
    "\u001b]0;Window Title\u0007\u001b[31mERROR\u001b[0m: \u0000\u0007\u0008ok",
    "Progress 10%\rProgress 50%\rProgress 100%",
    "safe-\u202ereversed\u202c-end\r\nsecond\tline",
  ].join("\n");
  const fakeState: FakeSeg3State = {
    sendAttempts: 0,
    interruptCalls: 0,
    markReadCalls: 0,
    uploadedImages: 0,
    terminalScreenContent: dirtyScreen,
  };
  setupBoardForFixes(fakeState);

  await waitFor(() => {
    expect(screen.getByTestId("plain-terminals-toggle-repo:1111111111111111")).toBeTruthy();
  });
  await user.click(screen.getByTestId("plain-terminals-toggle-repo:1111111111111111"));
  await user.click(screen.getByRole("button", { name: "查看终端 dev-shell 的画面" }));

  await waitFor(() => {
    expect(screen.getByTestId("terminal-screen-content")).toBeTruthy();
  });
  const rendered = screen.getByTestId("terminal-screen-content").textContent;
  expect(rendered).toBe("ERROR: ok\nProgress 100%\nsafe-reversed-end\nsecond\tline");
});
