// @vitest-environment happy-dom
// #299 验收测试：第 1、2 条（看板上不再有「未隔离」标记、横幅，也不再问后台隔离状态）。
// 只从外面看：看板公开入口（../index.ts）渲染出的整页文字，和看板经全局 fetch 发出去的每个请求。
// 不注入任何请求客户端，看板用它默认的请求层，全局 fetch 换成记账的假后台；
// 「AI 列表」由假的实时事件流喂进去（第 2 条另有一条连事件流也不注入）。
import {
  Segment6BoardEventSchema,
  type ConversationEvent,
  type Segment6BoardEvent,
} from "@orca-board/contract";
import { enMessages, zhCnMessages } from "@orca-board/i18n";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import {
  BoardApp,
  createBrowserCredentialStore,
  type ConversationStreamAdapter,
  type EventStreamAdapter,
  type StorageLike,
} from "../index.ts";

const BASE_URL = "http://127.0.0.1:47130";
const SERVER_TIME = "2026-12-09T10:00:00.000Z";
const REPO_ID = "repo:2992992992992992";

// 第 1 条点名的字样，英文对应：role_unisolated「Unisolated」、未配置横幅「No dedicated AI account ...」。
const FORBIDDEN_WORDING: readonly RegExp[] = [
  /未隔离/u,
  /尚未配置独立 AI 账号/u,
  /unisolated/iu,
  /no dedicated ai account/iu,
];

// isolationMode 的各种取值，外加一个没有这个字段的。
const AGENT_CASES = [
  { id: "m2:t1", machineCode: "m2", machineLabel: "orca-ai", name: "ai-account-worker", isolationMode: "ai_account" },
  { id: "m1:t2", machineCode: "m1", machineLabel: null, name: "degraded-worker", isolationMode: "owner_account_degraded" },
  { id: "m1:t3", machineCode: "m1", machineLabel: null, name: "manual-claude", isolationMode: "owner_account_manual" },
  { id: "m3:t4", machineCode: "m3", machineLabel: "remote-box", name: "no-mode-worker" },
] as const;

// 假后台对隔离状态的回答：未配置 AI 账号（老看板据此亮「尚未配置独立 AI 账号」横幅）。
const NOT_CONFIGURED_STATUS = {
  serverTime: SERVER_TIME, state: "unisolated_not_configured", aiAccountInstalled: false, selfCheckPassed: false,
  bannerRed: true, machineCode: null, machineLabel: null, checkedAt: null, failedCheckName: null, checks: [],
};

function makeSnapshot(seq: number): Segment6BoardEvent {
  return Segment6BoardEventSchema.parse({
    kind: "snapshot",
    seq,
    serverTime: SERVER_TIME,
    reason: seq === 1 ? "initial" : "resync",
    projects: [
      {
        kind: "remote_repo",
        id: REPO_ID,
        machineCode: null,
        name: "isolation-free",
        agents: AGENT_CASES.map((agent) => ({
          ...agent,
          terminalId: agent.id,
          projectId: REPO_ID,
          parentTerminalId: null,
          roleLabel: null,
          groupLabel: null,
          provider: "claude_code",
          status: "working",
          waitingKind: null,
          statusSince: "2026-12-09T09:50:00.000Z",
          activity: null,
          turnSeq: 1,
        })),
      },
    ],
  });
}

class EventFeed<T> {
  private readonly queue: T[] = [];
  private wake: (() => void) | null = null;
  private closed = false;

  constructor(signal: AbortSignal) {
    signal.addEventListener("abort", () => {
      this.close();
    });
  }

  push(item: T): void {
    this.queue.push(item);
    this.notify();
  }

  close(): void {
    this.closed = true;
    this.notify();
  }

  async *items(): AsyncGenerator<T> {
    while (!this.closed || this.queue.length > 0) {
      const next = this.queue.shift();
      if (next !== undefined) {
        yield next;
      } else if (!this.closed) {
        await new Promise<void>((resolve) => {
          this.wake = resolve;
        });
      }
    }
  }

  private notify(): void {
    const wake = this.wake;
    this.wake = null;
    wake?.();
  }
}

interface RecordedRequest {
  readonly method: string;
  readonly path: string;
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
}

function answer(method: string, path: string): Response {
  if (path.endsWith("/isolation/status") || path.endsWith("/isolation/check")) {
    return jsonResponse(NOT_CONFIGURED_STATUS);
  }
  if (method === "GET" && path === "/api/questions") {
    return jsonResponse({ serverTime: SERVER_TIME, totalCount: 0, questions: [], groups: [] });
  }
  if (method === "GET" && path === "/api/front-gate/blocked") {
    return jsonResponse({ serverTime: SERVER_TIME, pendingCount: 0, items: [] });
  }
  const conversation = /^\/api\/agents\/([^/]+)\/conversation$/u.exec(path);
  if (method === "GET" && conversation !== null) {
    return jsonResponse({
      agentId: conversation[1] ?? "",
      blocks: [],
      conversationSeq: 0,
      hasMoreOlder: false,
      hasPreviousSessions: false,
      isCurrentSession: true,
      mode: "empty",
      olderCursor: null,
      serverTime: SERVER_TIME,
      sessionId: null,
    });
  }
  return new Response("Not Found", { status: 404 });
}

function stubBackend(): RecordedRequest[] {
  const requests: RecordedRequest[] = [];
  const fakeFetch: typeof globalThis.fetch = (input, init) => {
    const request = input instanceof Request ? input : new Request(input, init);
    const path = decodeURIComponent(new URL(request.url).pathname);
    requests.push({ method: request.method, path });
    return Promise.resolve(answer(request.method, path));
  };
  vi.stubGlobal("fetch", fakeFetch);
  return requests;
}

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => void map.set(key, value),
    removeItem: (key) => void map.delete(key),
  };
}

function mountBoard(options: { readonly feedAgents: boolean }) {
  const requests = stubBackend();
  const credentialStore = createBrowserCredentialStore(createMemoryStorage());
  credentialStore.write("tok-board-device");
  const boardFeeds: Array<EventFeed<Segment6BoardEvent>> = [];
  const eventStreamAdapter: EventStreamAdapter = {
    subscribeEvents: (...args) => {
      const feed = new EventFeed<Segment6BoardEvent>(args[1].signal);
      boardFeeds.push(feed);
      feed.push(makeSnapshot(boardFeeds.length));
      return Promise.resolve(feed.items());
    },
  };
  const conversationStreamAdapter: ConversationStreamAdapter = {
    subscribeConversation: (...args) =>
      Promise.resolve(new EventFeed<ConversationEvent>(args[1].signal).items()),
  };
  render(
    <BoardApp
      baseUrl={BASE_URL}
      credentialStore={credentialStore}
      initialLocale="zh-CN"
      now={() => Date.parse(SERVER_TIME)}
      locationHistory={{
        location: { pathname: "/", search: "", hash: "" },
        history: { replaceState: () => undefined },
      }}
      {...(options.feedAgents ? { eventStreamAdapter, conversationStreamAdapter } : {})}
    />,
  );
  return { requests, boardFeeds };
}

const TEXT_ATTRIBUTES = ["title", "aria-label", "aria-description", "placeholder", "alt"] as const;

// 整页能看到的字：正文、悬停提示和读屏文字、页面标题。
function pageText(): string {
  const parts = [document.title, document.body.textContent];
  for (const element of document.body.querySelectorAll("*")) {
    for (const attribute of TEXT_ATTRIBUTES) {
      const value = element.getAttribute(attribute);
      if (value !== null) parts.push(value);
    }
  }
  return parts.join("\n");
}

function findForbiddenWording(text: string): string[] {
  return FORBIDDEN_WORDING.flatMap((pattern) => {
    const match = pattern.exec(text);
    if (match === null) return [];
    const start = Math.max(0, match.index - 20);
    return [`${String(pattern)} …${text.slice(start, match.index + match[0].length + 20).replace(/\s+/gu, " ")}…`];
  });
}

function expectNoUnisolatedWording(where: string): void {
  expect(findForbiddenWording(pageText()), `${where}出现了「未隔离」类字样`).toEqual([]);
}

// 依次打开 AI 列表页、每个 AI 的对话页、拦下/放行页、待答问题页；每到一页调一次 onPage。
async function visitEveryPage(onPage: (where: string) => void): Promise<void> {
  const user = userEvent.setup();
  for (const agent of AGENT_CASES) {
    await screen.findByTestId(`agent-row-${agent.id}`);
  }
  onPage("AI 列表页");

  for (const agent of AGENT_CASES) {
    await user.click(screen.getByTestId(`agent-open-${agent.id}`));
    await screen.findByTestId("conversation-view");
    onPage(`${agent.id}（isolationMode=${"isolationMode" in agent ? agent.isolationMode : "没有"}）对话页`);
  }

  await user.click(screen.getByTestId("nav-blocked-button"));
  await screen.findByTestId("blocked-list-view");
  onPage("拦下/放行页");

  await user.click(screen.getByTestId("nav-questions-button"));
  await screen.findByTestId("question-inbox-view");
  onPage("待答问题页");
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("第 1 条：中文界面下，AI 的 isolationMode 为 ai_account / owner_account_degraded / owner_account_manual / 没有，各页面都不出现「未隔离」「尚未配置独立 AI 账号」", async () => {
  const { requests } = mountBoard({ feedAgents: true });
  await waitFor(() => {
    expect(requests.some((r) => r.path === "/api/front-gate/blocked")).toBe(true);
  });
  await visitEveryPage((where) => {
    expectNoUnisolatedWording(`中文${where}`);
  });
});

it("第 1 条：英文界面下，同样的 AI 列表各页面都不出现 Unisolated、No dedicated AI account", async () => {
  const user = userEvent.setup();
  mountBoard({ feedAgents: true });
  await screen.findByTestId(`agent-row-${AGENT_CASES[0].id}`);
  await user.click(screen.getByTestId("locale-toggle"));
  await waitFor(() => {
    expect(document.documentElement.lang).toBe("en");
  });
  await visitEveryPage((where) => {
    expectNoUnisolatedWording(`英文${where}`);
  });
});

it("第 1 条：看板 i18n（中英）里没有「未隔离」「尚未配置独立 AI 账号」及英文对应字样的键", () => {
  const boardNamespaces = ["board.", "blocked.", "conversation.", "questions."];
  for (const [locale, messages] of [["zh-CN", zhCnMessages], ["en", enMessages]] as const) {
    const boardEntries = Object.entries(messages).filter(([key]) =>
      boardNamespaces.some((prefix) => key.startsWith(prefix)));
    expect(boardEntries.length, `${locale} 看板词典是空的`).toBeGreaterThan(0);
    const offending = boardEntries
      .filter(([key, value]) => /unisolated/iu.test(key) || findForbiddenWording(JSON.stringify(value)).length > 0)
      .map(([key]) => key);
    expect(offending, `${locale} 看板词典里还有这些键`).toEqual([]);
    for (const removedKey of [
      "board.role_unisolated",
      "board.agent_unisolated_manual_hint",
      "board.agent_unisolated_degraded_hint",
      "board.isolation_not_configured_banner",
      "board.isolation_unconfirmed_banner",
    ]) {
      expect(Object.keys(messages), `${locale} 词典`).not.toContain(removedKey);
    }
  }
});

function isolationRequests(requests: readonly RecordedRequest[]): string[] {
  return requests
    .filter((r) => r.path.includes("/isolation/status") || r.path.includes("/isolation/check"))
    .map((r) => `${r.method} ${r.path}`);
}

it("第 2 条：看板加载（什么都不注入、全走默认请求层）及之后一分钟里，不请求 /isolation/status、/isolation/check", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { requests } = mountBoard({ feedAgents: false });
  await vi.advanceTimersByTimeAsync(0);
  expect(requests.some((r) => r.path === "/api/events"), "看板没有发出加载请求，测试没测到东西").toBe(true);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(isolationRequests(requests)).toEqual([]);
});

it("第 2 条：看板运行中（翻遍各页、切语言、实时事件流断线重连、一分钟定时重试）不请求 /isolation/status、/isolation/check", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const { requests, boardFeeds } = mountBoard({ feedAgents: true });
  await visitEveryPage(() => undefined);
  const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  await user.click(screen.getByTestId("locale-toggle"));

  boardFeeds[0]?.close();
  await vi.advanceTimersByTimeAsync(15_000);
  expect(boardFeeds.length, "事件流没有重连，测试没测到重连").toBeGreaterThan(1);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(requests.length, "看板没发出任何请求，测试没测到东西").toBeGreaterThan(0);
  expect(isolationRequests(requests)).toEqual([]);
});
