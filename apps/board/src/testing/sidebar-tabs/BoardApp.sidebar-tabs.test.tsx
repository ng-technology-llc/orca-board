// @vitest-environment happy-dom
import type { ConversationEvent, Segment3BoardEvent } from "@orca-board/contract";
import { enMessages, zhCnMessages, type Locale } from "@orca-board/i18n";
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
  makeSeg3BoardSnapshot,
} from "../conversation/board-conversation-test-fixture.ts";

// #457 验收标准 7（组件测试）：宽屏（1280px）打开一个 AI 的对话后，左栏 `aside.board-sidebar` 顶上有一排标签
// （role=tablist），里面只有一个 role=tab「对话」、aria-selected=true；中文、英文界面的文字分别是两份词典里
// 同一个键的值。真浏览器里的位置和可见性见 apps/server/src/board-project-rows.e2e.test.ts。

const OPEN_AGENT = "m1:t2";
const FOCUSABLE = 'button, a[href], input, select, textarea, [tabindex], [role="tab"], [role="button"]';

function setViewportWidth(width: number): void {
  const api: unknown = Reflect.get(window, "happyDOM");
  const setViewport: unknown = typeof api === "object" && api !== null ? Reflect.get(api, "setViewport") : undefined;
  if (typeof setViewport !== "function") throw new Error("happy-dom viewport API missing");
  Reflect.apply(setViewport, api, [{ width, height: 800 }]);
}

function renderWideBoard(locale: Locale): void {
  setViewportWidth(1280);
  const credentialStore = createBrowserCredentialStore(createMemoryStorage());
  credentialStore.write("tok-owner");
  const boardStream = new QueueStream<Segment3BoardEvent>();
  const convStream = new QueueStream<ConversationEvent>();
  const apiBundle = createBoardApiClient({
    baseUrl: "http://127.0.0.1:47130", getToken: () => credentialStore.read(),
    fetch: createFakeSeg3Fetch({ sendAttempts: 0, interruptCalls: 0, markReadCalls: 0, uploadedImages: 0 }, convStream),
  });
  const eventAdapter: EventStreamAdapter = { subscribeEvents: (...args) => Promise.resolve(boardStream.toIterable(args[1].signal)) };
  const convAdapter: ConversationStreamAdapter = { subscribeConversation: (...args) => Promise.resolve(convStream.toIterable(args[1].signal)) };
  render(
    <BoardApp
      apiBundle={apiBundle} eventStreamAdapter={eventAdapter} conversationStreamAdapter={convAdapter}
      credentialStore={credentialStore} initialLocale={locale} onReload={vi.fn()}
      now={() => Date.parse("2026-12-07T10:10:00.000Z")}
      locationHistory={{ location: { pathname: "/", search: "", hash: "" }, history: { replaceState: () => undefined } }}
    />,
  );
  boardStream.push(makeSeg3BoardSnapshot());
}

interface TabStrip {
  readonly tabLists: number;
  readonly tabs: number;
  readonly selected: string | null;
  readonly disabled: boolean;
  readonly otherFocusables: number;
  readonly onlyTabText: boolean;
  readonly beforeProjects: boolean;
  readonly text: string;
}

function readTabStrip(sidebar: Element): TabStrip {
  const lists = Array.from(sidebar.querySelectorAll('[role="tablist"]'));
  const list = lists[0];
  const tabs = list === undefined ? [] : Array.from(list.querySelectorAll('[role="tab"]'));
  const tab = tabs[0];
  const text = (tab?.textContent ?? "").trim();
  const others = list === undefined ? [] : Array.from(list.querySelectorAll(FOCUSABLE)).filter((el) => tab === undefined || !tab.contains(el));
  const projects = Array.from(sidebar.querySelectorAll('[data-testid^="project-section-"], [data-testid^="project-row-"]'));
  return {
    tabLists: lists.length,
    tabs: tabs.length,
    selected: tab?.getAttribute("aria-selected") ?? null,
    disabled: tab !== undefined && (tab.hasAttribute("disabled") || tab.getAttribute("aria-disabled") === "true"),
    otherFocusables: others.length,
    onlyTabText: list !== undefined && list.textContent.trim() === text,
    beforeProjects: list !== undefined && projects.length > 0
      && projects.every((el) => (list.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0),
    text,
  };
}

async function openConversationAndReadTabs(locale: Locale): Promise<TabStrip> {
  const user = userEvent.setup();
  renderWideBoard(locale);
  const list = await screen.findByTestId("project-list");
  await user.click(await within(list).findByTestId(`agent-open-${OPEN_AGENT}`));
  const sidebar = await waitFor(() => {
    const found = document.querySelector("aside.board-sidebar");
    if (found === null) throw new Error("no left column yet");
    expect(found.querySelector(`[role="treeitem"][data-terminal-id="${OPEN_AGENT}"][aria-selected="true"]`), "打开的 AI 在左栏是选中的").not.toBeNull();
    return found;
  });
  const strip = readTabStrip(sidebar);
  cleanup();
  return strip;
}

function keysWithValue(messages: Readonly<Record<string, unknown>>, text: string): string[] {
  return Object.entries(messages).filter(([, value]) => value === text).map(([key]) => key);
}

afterEach(() => {
  cleanup();
  setViewportWidth(1024);
});

it("#457 标准 7 标签排：左栏顶上一排标签只有一个「对话」（英文界面是对应的英文词），选中状态，文字来自两份词典的同一个键", async () => {
  const zh = await openConversationAndReadTabs("zh-CN");
  const en = await openConversationAndReadTabs("en");
  const shape = { tabLists: 1, tabs: 1, selected: "true", disabled: false, otherFocusables: 0, onlyTabText: true, beforeProjects: true };
  expect({ ...zh, text: undefined }, "中文界面：一个 tablist、一个 tab，选中、没禁用、没有别的能点的东西，排在项目前面").toEqual({ ...shape, text: undefined });
  expect({ ...en, text: undefined }, "英文界面：同上").toEqual({ ...shape, text: undefined });
  expect(zh.text, "中文界面的标签叫「对话」").toBe("对话");
  expect(en.text, "英文界面的标签是英文词，不是中文").toMatch(/^[A-Za-z][A-Za-z -]*$/u);

  const zhKeys = keysWithValue(zhCnMessages, zh.text);
  const enKeys = new Set(keysWithValue(enMessages, en.text));
  expect(zhKeys.filter((key) => enKeys.has(key)), `中文词典里值为「${zh.text}」、英文词典里同一个键的值为「${en.text}」的键至少有一个`).not.toEqual([]);
});
