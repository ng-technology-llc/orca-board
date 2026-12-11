// @vitest-environment happy-dom
// #349 验收测试：第 1 条（看板任何页面都没有「拦下」页、顶栏「拦下」按钮、「有待放行」横条，中英文都不出现这些字样）。
// 假后台、假事件流、翻页和查字样的办法见 ./blocked-page-removed-test-fixture.ts。
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { BoardApp } from "../../index.ts";
import {
  createBoardHarness,
  forbiddenWordingOnEveryPage,
  forbiddenWordingOnPage,
  loadWithPendingQuestions,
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

it("criterion 1: 中文界面，有 AI、有普通终端、有待答问题时，各页面都没有拦下页、顶栏「拦下」按钮、「有待放行」横条的字样", async () => {
  const board = createBoardHarness({ withProjects: true });
  render(<BoardApp {...board.props} />);
  await loadWithPendingQuestions(board);
  const findings = [
    ...forbiddenWordingOnPage("中文 AI 列表页（刚加载完）"),
    ...(await forbiddenWordingOnEveryPage("zh-CN")),
  ];
  expect(findings, NO_WORDING).toEqual([]);
});

it("criterion 1: 英文界面，有 AI、有普通终端、有待答问题时，各页面都没有 Blocked、View blocked 等字样", async () => {
  const board = createBoardHarness({ withProjects: true });
  render(<BoardApp {...board.props} />);
  await loadWithPendingQuestions(board);
  await switchToEnglish();
  const findings = [
    ...forbiddenWordingOnPage("英文 AI 列表页（刚切换语言）"),
    ...(await forbiddenWordingOnEveryPage("en")),
  ];
  expect(findings, NO_WORDING).toEqual([]);
});

it("criterion 1: 一个 AI 都没有（空列表页）、有待答问题时，中英文都没有顶栏「拦下」按钮和「有待放行」横条的字样", async () => {
  const board = createBoardHarness({ withProjects: false });
  render(<BoardApp {...board.props} />);
  await screen.findByTestId("board-empty");
  await waitFor(() => {
    expect(board.requests.some((r) => r.method === "GET" && r.path === "/api/questions")).toBe(true);
  });
  await settle();
  expect(screen.queryAllByRole("alert"), "看板报了错").toEqual([]);
  const findings = forbiddenWordingOnPage("中文空列表页");
  await switchToEnglish();
  await settle();
  findings.push(...forbiddenWordingOnPage("英文空列表页"));
  expect(findings, NO_WORDING).toEqual([]);
});
