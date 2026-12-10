import type { Page } from "playwright-core";
import { expect, it } from "vitest";
import { z } from "zod";
import type { SseDropProxy } from "./board-seg5-sse-proxy.ts";
import { firstInMainArea, LEFT_COLUMN_JS, readTokenColor, withShellBoard, type ShellTerminal } from "./board-shell-test-fixture.ts";

// #398 验收第 7 条：断线退灰。板子和后台之间的实时连接被真的切断（代理掐掉事件流、把重连挡住），
// 左栏每个彩点、总览里每个状态、每个「N 个等你」角标的颜色都要等于取值表 --color-text-muted；
// 放行重连后恢复断线前的颜色。分两段量：没选终端时（总览 + 角标，左栏在就连彩点一起），
// 选一个 AI 后（左栏彩点 + 角标）。
// - 彩点：左栏里的 [data-status-dot]；颜色 = 里面图形实际画出来的填充 / 描边色（没有图形就用它的文字色）。
// - 总览里的状态：主区里文字正好是某个状态名的元素；颜色 = 文字色。
// - 角标：页面上文字是「N 个等你」的元素；颜色 = 文字色。
const TERMINALS: readonly ShellTerminal[] = [
  { address: "t1", name: "alpha-waiting", project: "alpha-repo", status: "blocked" },
  { address: "t2", name: "alpha-working", project: "alpha-repo", status: "working" },
  { address: "t3", name: "alpha-replied", project: "alpha-repo", status: "done" },
  { address: "t4", name: "alpha-idle", project: "alpha-repo", status: "idle" },
  { address: "t5", name: "beta-broken", project: "beta-repo", status: "error" },
  { address: "t6", name: "beta-quiet", project: "beta-repo", status: "unreported" },
  { address: "t7", name: "beta-waiting", project: "beta-repo", status: "blocked" },
];
const STATUS_NAMES = ["等你 · 要批准", "等你 · 要回答", "等你 · 要登录", "处理中", "待查看", "出错", "完成", "未知"];
const WAITING_BADGE = /^\d+ 个等你$/u;

const PaintSchema = z.array(z.object({ key: z.string(), colors: z.array(z.string()) }));
type Paint = z.infer<typeof PaintSchema>;

async function readPaint(page: Page, withOverview: boolean): Promise<Paint> {
  return PaintSchema.parse(await page.evaluate(`(() => {
    const column = ${LEFT_COLUMN_JS}();
    const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden"; };
    const inColumn = (el) => column !== null && column.contains(el);
    const painted = (el) => {
      const inks = [...el.querySelectorAll("path, circle, rect, ellipse, polygon, polyline, line")].flatMap((shape) => {
        const cs = getComputedStyle(shape);
        return [cs.fill, cs.stroke].filter((c) => c !== "none" && !/^rgba\\([^)]*,\\s*0\\)$/.test(c));
      });
      return inks.length > 0 ? [...new Set(inks)] : [getComputedStyle(el).color];
    };
    const leaves = [...document.querySelectorAll("body *")].filter((el) => el.childElementCount === 0 && shown(el));
    const dots = column === null ? [] : [...column.querySelectorAll("[data-status-dot]")].filter(shown).map((el, i) =>
      ({ key: "dot " + (el.closest("[data-terminal-id]")?.getAttribute("data-terminal-id") ?? "?") + " " + el.getAttribute("data-status-dot") + " #" + i, colors: painted(el) }));
    const statuses = ${String(withOverview)} ? leaves.filter((el) => !inColumn(el) && ${JSON.stringify(STATUS_NAMES)}.includes(el.textContent.trim()))
      .map((el, i) => ({ key: "status " + el.textContent.trim() + " #" + i, colors: [getComputedStyle(el).color] })) : [];
    const badges = leaves.filter((el) => ${String(WAITING_BADGE)}.test(el.textContent.trim()))
      .map((el, i) => ({ key: "badge " + el.textContent.trim() + " #" + i, colors: [getComputedStyle(el).color] }));
    return [...dots, ...statuses, ...badges];
  })()`));
}

function notMuted(paint: Paint, muted: string): readonly string[] {
  return paint.filter((entry) => entry.colors.some((c) => c !== muted)).map((entry) => `${entry.key}: ${entry.colors.join(" / ")}`);
}

async function expectGreyWhileCutOff(page: Page, proxy: SseDropProxy, stage: string, withOverview: boolean): Promise<void> {
  const muted = await readTokenColor(page, "--color-text-muted");
  const before = await readPaint(page, withOverview);
  expect(notMuted(before, muted).length, `${stage}：断线前有带颜色的状态（量得到东西）`).toBeGreaterThan(0);

  const gate = proxy.dropActiveSseAndGateNextReconnect();
  await gate.nextRequestReady;
  await expect.poll(async () => notMuted(await readPaint(page, withOverview), muted), {
    message: `${stage}：断线后这些颜色都该等于 --color-text-muted（${muted}）`, timeout: 5_000,
  }).toEqual([]);
  expect((await readPaint(page, withOverview)).map((e) => e.key), `${stage}：断线后量到的还是同一批东西`).toEqual(before.map((e) => e.key));

  gate.release();
  await expect.poll(() => readPaint(page, withOverview), { message: `${stage}：连上后恢复断线前的颜色`, timeout: 5_000 }).toEqual(before);
}

it("#398 验收 7 断线退灰：后台断线后左栏彩点、总览里的状态、等人的角标都等于 --color-text-muted，连上后恢复原色", async () => {
  await withShellBoard(TERMINALS, async ({ openBoard, proxy }) => {
    const page = await openBoard({ viewport: { width: 1280, height: 800 }, locale: "zh-CN" });
    const overview = await readPaint(page, true);
    expect(overview.filter((e) => e.key.startsWith("status ")).length, "没选终端：总览里每个 AI 的状态都量到").toBe(TERMINALS.length);
    expect(overview.filter((e) => e.key.startsWith("badge ")).length, "没选终端：量到等人的角标").toBeGreaterThan(0);
    await expectGreyWhileCutOff(page, proxy, "没选终端", true);

    await (await firstInMainArea(page, page.getByText("alpha-idle", { exact: true }))).click();
    await page.getByTestId("conversation-view").waitFor({ state: "visible", timeout: 5_000 });
    const collapsedProjects = page.locator('aside.board-sidebar [data-testid^="project-row-"] [aria-expanded="false"]');
    while ((await collapsedProjects.count()) > 0) {
      await collapsedProjects.first().click();
    }
    const sidebar = await readPaint(page, false);
    expect(sidebar.filter((e) => e.key.startsWith("dot ")).length, "选了 AI：左栏每个 AI 的彩点都量到").toBe(TERMINALS.length);
    await expectGreyWhileCutOff(page, proxy, "选了 AI", false);
  });
});
