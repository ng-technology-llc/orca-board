// @vitest-environment happy-dom
// #349 验收测试：第 2 条（看板加载和运行时不再请求 frontGate.listBlocked、frontGate.approveBlocked）。
// 看板用它默认的请求层，全局 fetch 换成记账的假后台，查有没有发往 /api/front-gate/blocked…（拦下列表、放行）的请求。
// 假后台、假事件流、翻页的办法见 ./blocked-page-removed-test-fixture.ts。
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { BoardApp } from "../index.ts";
import {
  blockedRequests,
  createBoardHarness,
  firstFeed,
  forbiddenWordingOnEveryPage,
  frontGateChanged,
  questionsChanged,
} from "./blocked-page-removed-test-fixture.ts";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("criterion 2: 看板加载及之后一分钟里，不请求拦下列表（frontGate.listBlocked）、放行（frontGate.approveBlocked）", async () => {
  const board = createBoardHarness({ withProjects: true });
  render(<BoardApp {...board.props} />);
  await vi.advanceTimersByTimeAsync(0);
  await waitFor(() => {
    expect(board.requests.some((r) => r.path === "/api/questions"), "看板没有发出加载请求，测试没测到东西").toBe(true);
  });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(blockedRequests(board.requests)).toEqual([]);
});

it("criterion 2: 看板运行中（翻遍各页、切语言、收 front_gate_changed 和 questions_changed 事件、事件流断线重连）不请求拦下列表、放行", async () => {
  const board = createBoardHarness({ withProjects: true });
  render(<BoardApp {...board.props} />);
  await forbiddenWordingOnEveryPage("zh-CN");
  const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
  await user.click(screen.getByTestId("locale-toggle"));

  const questionCalls = (): number => board.requests.filter((r) => r.path === "/api/questions").length;
  const questionCallsBefore = questionCalls();
  firstFeed(board).push(frontGateChanged(1, 4));
  firstFeed(board).push(questionsChanged(1, 2));
  await vi.advanceTimersByTimeAsync(1_000);
  await waitFor(() => {
    expect(questionCalls(), "看板没处理实时事件，测试没测到收事件").toBeGreaterThan(questionCallsBefore);
  });

  firstFeed(board).close();
  await vi.advanceTimersByTimeAsync(15_000);
  expect(board.feeds.length, "事件流没有重连，测试没测到重连").toBeGreaterThan(1);
  board.feeds.at(-1)?.push(frontGateChanged(board.feeds.length, 1));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(blockedRequests(board.requests)).toEqual([]);
});
