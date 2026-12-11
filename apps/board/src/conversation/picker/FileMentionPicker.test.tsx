// @vitest-environment happy-dom
import {
  AgentSummarySchema,
  type AgentFilesUnavailableReason,
  type AgentSummary,
} from "@orca-board/contract";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it } from "vitest";
import { createBoardApiClient } from "../../shared/api-client.ts";
import { MessageComposer } from "../composer/MessageComposer.tsx";
import type { OwnerSendClient } from "../composer/owner-send-client.ts";

afterEach(() => {
  cleanup();
});

function makeAgent(
  provider: "claude_code" | "agy",
  id: "m1:t1" | "m1:t2" = "m1:t1",
): AgentSummary {
  return AgentSummarySchema.parse({
    id, terminalId: id, machineCode: "m1", machineLabel: null, projectId: "repo:1111111111111111",
    name: provider === "claude_code" ? "claude-dev" : "agy-dev",
    parentTerminalId: null, roleLabel: null, groupLabel: null, provider, status: "idle",
    waitingKind: null, statusSince: "2026-12-11T09:00:00.000Z", activity: null, turnSeq: 1,
  });
}

interface FilesFetchCall {
  readonly query: string;
  readonly refresh: boolean;
}

type FilesReply =
  | { readonly root: string; readonly files: readonly string[] }
  | { readonly unavailable: AgentFilesUnavailableReason };

function makeFilesResponse(reply: FilesReply): Response {
  if ("unavailable" in reply) {
    return new Response(
      JSON.stringify({
        defined: true, status: 502, code: "AGENT_FILES_UNAVAILABLE", message: "AGENT_FILES_UNAVAILABLE",
        data: { params: { reason: reply.unavailable }, retryable: reply.unavailable !== "not_in_git_repo", aiHint: "retry_with_backoff" },
      }),
      { status: 502, headers: { "content-type": "application/json" } },
    );
  }
  return new Response(
    JSON.stringify({
      root: reply.root,
      files: reply.files.map((path) => ({ path })),
      truncated: false, indexTruncated: false, fetchedAt: "2026-12-11T09:00:00.000Z",
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

function createFakeFetch(
  handler: (call: FilesFetchCall) => FilesReply | Promise<FilesReply>,
  calls: FilesFetchCall[],
): typeof globalThis.fetch {
  return async (input, init) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const url = new URL(req.url);
    if (url.pathname.endsWith("/slash-commands")) {
      return new Response(
        JSON.stringify({ supported: true, commands: [], fetchedAt: "2026-12-11T09:00:00.000Z" }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    const call: FilesFetchCall = {
      query: url.searchParams.get("query") ?? "",
      refresh: url.searchParams.get("refresh") === "true",
    };
    calls.push(call);
    const reply = await handler(call);
    return makeFilesResponse(reply);
  };
}

function renderFileComposer(options: {
  readonly agent?: AgentSummary;
  readonly locale?: "zh-CN" | "en";
  readonly handler: (call: FilesFetchCall) => FilesReply | Promise<FilesReply>;
}) {
  const calls: FilesFetchCall[] = [];
  const sent: string[] = [];
  const apiBundle = createBoardApiClient({
    baseUrl: "http://127.0.0.1:47130",
    getToken: () => "tok-owner",
    fetch: createFakeFetch(options.handler, calls),
  });
  const ownerSendClient: OwnerSendClient = {
    sendMessage: (input) => {
      sent.push(input.text);
      return Promise.resolve({
        messageId: "msg:001122334455", agentId: input.agentId,
        deliveryState: "delivered", sentAt: "2026-12-11T09:00:01.000Z", imageCount: 0,
      });
    },
  };
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <MessageComposer
        locale={options.locale ?? "zh-CN"}
        apiBundle={apiBundle}
        ownerSendClient={ownerSendClient}
        agent={options.agent ?? makeAgent("agy")}
        viewingPreviousSession={false}
        quotes={[]}
        onRemoveQuote={() => undefined}
        onQuotesSent={() => undefined}
        onBackToCurrentSession={() => undefined}
        onOpenTerminalFallback={() => undefined}
        onMessageSent={() => undefined}
        onUnauthorized={() => undefined}
        onVersionMismatch={() => undefined}
      />
    </QueryClientProvider>,
  );
  return { calls, sent };
}

it("does not intercept file picker navigation or selection keys during IME composition", async () => {
  const user = userEvent.setup();
  const { sent } = renderFileComposer({
    handler: () => ({ root: "/work/repo", files: ["README.md", "src/app.ts"] }),
  });
  const textarea = screen.getByTestId("composer-textarea");

  await user.type(textarea, "@");
  await waitFor(() => {
    expect(screen.getAllByRole("option")).toHaveLength(2);
  });
  const initialActive = textarea.getAttribute("aria-activedescendant");
  expect(initialActive).not.toBeNull();

  fireEvent.compositionStart(textarea);
  for (const key of ["ArrowDown", "ArrowUp", "Enter", "Tab", "Escape"]) {
    const notCanceled = fireEvent.keyDown(textarea, { key });
    expect(notCanceled).toBe(true);
  }
  expect(textarea.getAttribute("aria-activedescendant")).toBe(initialActive);
  expect(sent).toEqual([]);

  fireEvent.compositionEnd(textarea);
  fireEvent.keyDown(textarea, { key: "ArrowDown" });
  fireEvent.keyDown(textarea, { key: "Enter" });
  await waitFor(() => {
    expect(screen.queryByRole("listbox")).toBeNull();
  });
  expect(textarea instanceof HTMLTextAreaElement ? textarea.value : "").toBe("/work/repo/src/app.ts ");
  expect(sent).toEqual([]);
});

it("shows dedicated not-in-git-repo message without retry button and still allows sending", async () => {
  const user = userEvent.setup();
  const { sent } = renderFileComposer({
    locale: "zh-CN",
    handler: () => ({ unavailable: "not_in_git_repo" }),
  });
  const textarea = screen.getByTestId("composer-textarea");

  await user.type(textarea, "@");
  await waitFor(() => {
    expect(screen.getByText("当前工作目录不在 git 仓库里")).toBeTruthy();
  });
  expect(screen.queryByRole("button", { name: "重试" })).toBeNull();

  await user.keyboard("{Enter}");
  await waitFor(() => {
    expect(sent).toEqual(["@"]);
  });
});

it("ignores stale responses when an earlier query resolves after a newer query", async () => {
  const user = userEvent.setup();
  let resolveStale: (reply: FilesReply) => void = () => undefined;
  const stalePromise = new Promise<FilesReply>((resolve) => {
    resolveStale = resolve;
  });

  renderFileComposer({
    handler: (call) => {
      if (call.query === "") return stalePromise;
      return { root: "/work/repo", files: ["src/components/ComposerBox.tsx"] };
    },
  });
  const textarea = screen.getByTestId("composer-textarea");

  await user.type(textarea, "@");
  await waitFor(() => {
    expect(screen.getByText("读取中...")).toBeTruthy();
  });
  await user.type(textarea, "comp");
  await waitFor(() => {
    expect(screen.getByRole("option").textContent).toContain("ComposerBox.tsx");
  });

  resolveStale({ root: "/work/repo", files: ["stale-file.ts"] });
  await Promise.resolve();
  expect(screen.getAllByRole("option")).toHaveLength(1);
  expect(screen.getByRole("option").textContent).toContain("ComposerBox.tsx");
});

it("retries with refresh=true when retry button is clicked after an error", async () => {
  const user = userEvent.setup();
  const { calls } = renderFileComposer({
    locale: "en",
    handler: (call) =>
      call.refresh
        ? { root: "/work/repo", files: ["README.md"] }
        : { unavailable: "git_command_failed" },
  });
  const textarea = screen.getByTestId("composer-textarea");

  await user.type(textarea, "@");
  await waitFor(() => {
    expect(screen.getByText("Repository files are currently unavailable for this agent (git_command_failed).")).toBeTruthy();
  });
  expect(calls.some((c) => c.refresh)).toBe(false);

  await user.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => {
    expect(screen.getByRole("option").textContent).toContain("README.md");
  });
  expect(calls.some((c) => c.refresh)).toBe(true);
});
