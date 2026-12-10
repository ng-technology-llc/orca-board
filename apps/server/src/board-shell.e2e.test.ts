import type { Page } from "playwright-core";
import { expect, it } from "vitest";
import {
  boxOf,
  firstInMainArea,
  inMainArea,
  readLeftColumnBox,
  withShellBoard,
  type ShellTerminal,
  type Viewport,
} from "./board-shell-test-fixture.ts";

// #398 验收第 1、2 条：宽屏常驻左栏、外壳铺满。真浏览器里量位置和宽度，不认类名和组件结构。
const TERMINALS: readonly ShellTerminal[] = [
  { address: "t1", name: "alpha-waiting", project: "alpha-repo", status: "blocked" },
  { address: "t2", name: "alpha-working", project: "alpha-repo", status: "working" },
  { address: "t3", name: "alpha-replied", project: "alpha-repo", status: "done" },
  { address: "t4", name: "beta-idle", project: "beta-repo", status: "idle" },
  { address: "t5", name: "beta-broken", project: "beta-repo", status: "error" },
];
const PROJECTS = ["alpha-repo", "beta-repo"] as const;
const OPENED = "alpha-working";

async function leftColumnProblems(page: Page, when: string): Promise<string[]> {
  const column = await readLeftColumnBox(page);
  if (column === null) return [`${when}：左栏不在`];
  if (column.width < 299.5 || column.width > 360.5) return [`${when}：左栏宽 ${String(column.width)}px，不在 300–360px 之间`];
  return [];
}

async function overviewProblems(page: Page, size: string): Promise<string[]> {
  const problems: string[] = [];
  for (const name of [...PROJECTS, ...TERMINALS.map((t) => t.name)]) {
    const shown = await inMainArea(page, page.getByText(name, { exact: true }));
    if (shown.length === 0) problems.push(`${size} 没选终端：主区总览里看不到 ${name}`);
  }
  return problems;
}

async function openFromMainArea(page: Page, name: string): Promise<void> {
  await (await firstInMainArea(page, page.getByText(name, { exact: true }))).click();
  await page.getByTestId("conversation-view").waitFor({ state: "visible", timeout: 5_000 });
}

async function detailProblems(page: Page, size: string): Promise<string[]> {
  const column = await readLeftColumnBox(page);
  const detail = page.getByTestId("conversation-view");
  const detailBox = await boxOf(detail);
  const problems: string[] = [];
  if (column !== null && detailBox.left < column.right - 1) problems.push(`${size} 点 AI 后：详情不在左栏右侧的主区`);
  if (!(await detail.getByText(OPENED, { exact: true }).first().isVisible())) problems.push(`${size} 点 AI 后：主区不是 ${OPENED} 的详情`);
  return problems;
}

const SIZES: readonly Viewport[] = [{ width: 1280, height: 800 }, { width: 1920, height: 1080 }];

it("#398 验收 1 常驻左栏：1280×800 和 1920×1080 没选终端时左栏在且宽 300–360px、主区总览列出每个项目和 AI；点一个 AI 后左栏还在、主区是它的详情", async () => {
  await withShellBoard(TERMINALS, async ({ openBoard }) => {
    for (const viewport of SIZES) {
      const size = `${String(viewport.width)}×${String(viewport.height)}`;
      const page = await openBoard({ viewport, locale: "zh-CN" });
      const problems = [...(await leftColumnProblems(page, `${size} 没选终端`)), ...(await overviewProblems(page, size))];
      await openFromMainArea(page, OPENED);
      problems.push(...(await leftColumnProblems(page, `${size} 点 AI 后`)), ...(await detailProblems(page, size)));
      expect(problems, `${size}：宽屏常驻左栏`).toEqual([]);
      await page.context().close();
    }
  });
});

it("#398 验收 2 铺满：1920×1080 时主区右沿离窗口右沿不超过 24px（总览和详情都量）", async () => {
  await withShellBoard(TERMINALS, async ({ openBoard }) => {
    const viewport = { width: 1920, height: 1080 };
    const page = await openBoard({ viewport, locale: "zh-CN" });
    const overview = await boxOf(await firstInMainArea(page, page.getByTestId("project-list")));
    expect(viewport.width - overview.right, "总览：主区右沿离窗口右沿不超过 24px").toBeLessThanOrEqual(24);
    expect(overview.right, "总览：主区不伸出窗口").toBeLessThanOrEqual(viewport.width + 0.5);

    await openFromMainArea(page, OPENED);
    const detail = await boxOf(page.getByTestId("conversation-view"));
    expect(viewport.width - detail.right, "详情：主区右沿离窗口右沿不超过 24px").toBeLessThanOrEqual(24);
    expect(detail.right, "详情：主区不伸出窗口").toBeLessThanOrEqual(viewport.width + 0.5);
  });
});
