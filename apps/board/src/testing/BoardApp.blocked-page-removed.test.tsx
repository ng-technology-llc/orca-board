// @vitest-environment happy-dom
// #349 验收测试：第 1 条（看板任何页面都没有「拦下」页、顶栏「拦下」按钮、「有待放行」横条，中英文都不出现这些字样；
// 喂 front_gate_changed 不报错、不出现这些东西，之后的事件照常处理、不被当成漏了事件去重新同步）。
// 假后台、假事件流、翻页和查字样的办法见 ./blocked-page-removed-test-fixture.ts。
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BoardApp } from "../index.ts";
import {
  AGENTS,
  LATE_AGENT,
  agentActivity,
  agentUpserted,
  createBoardHarness,
  firstFeed,
  forbiddenWordingOnEveryPage,
  forbiddenWordingOnPage,
  frontGateChanged,
  loadWithNonZeroBlockedCount,
  settle,
  switchToEnglish,
} from "./blocked-page-removed-test-fixture.ts";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const NO_WORDING = "出现了拦下页、顶栏「拦下」按钮或「有待放行」横条的字样";

it("criterion 1: 中文界面，有 AI、有普通终端、有待答问题、拦下数非零时，各页面都没有拦下页、顶栏「拦下」按钮、「有待放行」横条的字样", async () => {
  const board = createBoardHarness({ withProjects: true });
  render(<BoardApp {...board.props} />);
  await loadWithNonZeroBlockedCount(board);
  const findings = [
    ...forbiddenWordingOnPage("中文 AI 列表页（刚加载完）"),
    ...(await forbiddenWordingOnEveryPage("zh-CN")),
  ];
  expect(findings, NO_WORDING).toEqual([]);
});

it("criterion 1: 英文界面，有 AI、有普通终端、有待答问题、拦下数非零时，各页面都没有 Blocked、View blocked、Front gate blocked … 等字样", async () => {
  const board = createBoardHarness({ withProjects: true });
  render(<BoardApp {...board.props} />);
  await loadWithNonZeroBlockedCount(board);
  await switchToEnglish();
  const findings = [
    ...forbiddenWordingOnPage("英文 AI 列表页（刚切换语言）"),
    ...(await forbiddenWordingOnEveryPage("en")),
  ];
  expect(findings, NO_WORDING).toEqual([]);
});

it("criterion 1: 一个 AI 都没有（空列表页）、有待答问题、拦下数非零时，中英文都没有顶栏「拦下」按钮和「有待放行」横条的字样", async () => {
  const board = createBoardHarness({ withProjects: false });
  render(<BoardApp {...board.props} />);
  await screen.findByTestId("board-empty");
  await screen.findByTestId("pending-questions-bar");
  firstFeed(board).push(frontGateChanged(1, 2));
  await settle();
  expect(screen.queryAllByRole("alert"), "看板报了错").toEqual([]);
  const findings = forbiddenWordingOnPage("中文空列表页");
  await switchToEnglish();
  await settle();
  findings.push(...forbiddenWordingOnPage("英文空列表页"));
  expect(findings, NO_WORDING).toEqual([]);
});

it("criterion 1: 喂 front_gate_changed 事件后看板不报错、不出现拦下字样；之后的普通事件照常显示，没有被当成漏了事件去重新同步", async () => {
  const board = createBoardHarness({ withProjects: true });
  render(<BoardApp {...board.props} />);
  await screen.findByTestId(`agent-row-${AGENTS[0].id}`);
  await screen.findByTestId("nav-questions-count");
  const consoleError = vi.spyOn(console, "error");
  const feed = firstFeed(board);
  feed.push(frontGateChanged(1, 2));
  feed.push(agentUpserted(2, LATE_AGENT));
  feed.push(frontGateChanged(2, 5));
  feed.push(agentActivity(2, AGENTS[1].id, "Rewriting the parser"));

  await waitFor(() => {
    expect(screen.getByTestId(`agent-row-${AGENTS[1].id}`).textContent).toContain("Rewriting the parser");
  });
  expect(screen.getByTestId(`agent-row-${LATE_AGENT.id}`).textContent).toContain(LATE_AGENT.name);
  await settle();

  expect(board.feeds.length, "看板重新订阅了实时事件流（当成漏了事件去重新同步）").toBe(1);
  expect(screen.queryAllByRole("alert"), "看板报了错").toEqual([]);
  expect(consoleError, "看板往控制台报了错").not.toHaveBeenCalled();
  const findings = forbiddenWordingOnPage("收到 front_gate_changed 后的中文 AI 列表页");
  await switchToEnglish();
  findings.push(...forbiddenWordingOnPage("收到 front_gate_changed 后的英文 AI 列表页"));
  expect(findings, NO_WORDING).toEqual([]);
});
