import type { Page } from "playwright-core";
import { expect, it } from "vitest";
import { z } from "zod";
import { COMPOSER_BROWSER_HELPERS, settleFrames, withComposerBoard } from "./board-composer-test-fixture.ts";

// #401 验收标准第 4 条（1440×900）：发话失败时的原位报错。发话接口回 503 TERMINAL_NOT_READY（照 board-seg3.e2e.test.ts 的造法在浏览器里
// 截住这一个请求），然后只读页面上看得到的：报错文字在哪、一共几行、前面有没有 ▲（文字或 ::before/::after 生成的都算）、
// 文字算出来的颜色，以及从这段文字往外、直到碰到发话框之前的每一层背景。
const WIDE = { width: 1440, height: 900 } as const;
const SEND_PATH = "/api/agents/m1:t1/messages";
const NOT_READY_MESSAGE = "终端刚启动还没稳住，请稍后重试发送。";
const NEAR_COMPOSER_PX = 40;

const InlineErrorSchema = z.object({
  rendered: z.string(),
  textColor: z.string(),
  dangerFg: z.string(),
  lineCount: z.number(),
  text: z.object({ left: z.number(), top: z.number(), right: z.number(), bottom: z.number() }),
  capsule: z.object({ left: z.number(), top: z.number(), right: z.number(), bottom: z.number() }),
  backgrounds: z.array(z.object({ color: z.string(), alpha: z.number(), image: z.string() })),
});
type InlineError = z.infer<typeof InlineErrorSchema>;

async function readInlineError(page: Page, message: string): Promise<InlineError> {
  await settleFrames(page);
  const raw: unknown = await page.evaluate(`(() => {${COMPOSER_BROWSER_HELPERS}
    const message = ${JSON.stringify(message)};
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node = null;
    for (let n = walker.nextNode(); n !== null && node === null; n = walker.nextNode()) if (n.data.includes(message)) node = n;
    if (node === null) throw new Error("error text not on the page");
    const host = node.parentElement;
    const textarea = byTestId("composer-textarea");
    let row = host;
    while (row.parentElement !== null && !row.parentElement.contains(textarea)) row = row.parentElement;
    const backgrounds = [];
    for (let el = host; ; el = el.parentElement) {
      const s = getComputedStyle(el);
      backgrounds.push({ color: s.backgroundColor, alpha: alphaOf(s.backgroundColor), image: s.backgroundImage });
      if (el === row) break;
    }
    const generated = (el, pseudo) => {
      const c = getComputedStyle(el, pseudo).content;
      const m = /^"([\\s\\S]*)"$/.exec(c ?? "");
      return m === null ? "" : m[1];
    };
    const renderedText = (el) => {
      if (getComputedStyle(el).display === "none") return "";
      let out = generated(el, "::before");
      for (const child of el.childNodes) out += child.nodeType === 3 ? child.data : child.nodeType === 1 ? renderedText(child) : "";
      return out + generated(el, "::after");
    };
    const range = document.createRange();
    range.selectNodeContents(node);
    const rects = Array.from(range.getClientRects()).filter((r) => r.width > 0 && r.height > 0).sort((a, b) => a.top - b.top);
    let lineCount = 0;
    let lineBottom = -Infinity;
    for (const r of rects) { if (r.top >= lineBottom - 2) { lineCount += 1; lineBottom = r.bottom; } else lineBottom = Math.max(lineBottom, r.bottom); }
    const probe = document.createElement("span");
    probe.style.color = "var(--color-danger-fg)";
    document.body.appendChild(probe);
    const dangerFg = getComputedStyle(probe).color;
    probe.remove();
    const t = range.getBoundingClientRect();
    return {
      rendered: renderedText(row), textColor: getComputedStyle(host).color, dangerFg, lineCount,
      text: { left: t.left, top: t.top, right: t.right, bottom: t.bottom }, capsule: box(capsuleOf()), backgrounds,
    };
  })()`);
  return InlineErrorSchema.parse(raw);
}

it("验收 4 报错：发话失败时报错在发话框旁边一行显示，前面有 ▲，文字颜色等于 --color-danger-fg，背景透明（不是满红块）", async () => {
  await withComposerBoard({ viewport: WIDE, locales: ["zh-CN"] }, async ({ page }) => {
    await page.route((url) => decodeURIComponent(url.pathname) === SEND_PATH, (route) => route.fulfill({
      status: 503,
      contentType: "application/json",
      body: JSON.stringify({
        defined: true, status: 503, code: "TERMINAL_NOT_READY", message: "TERMINAL_NOT_READY",
        data: { params: { agentId: "m1:t1" }, retryable: true, aiHint: "retry_with_backoff" },
      }),
    }));
    await page.getByTestId("composer-textarea").fill("这句会发失败");
    await page.getByTestId("composer-send-button").click();
    await page.getByText(NOT_READY_MESSAGE).waitFor({ state: "visible" });

    const shown = await readInlineError(page, NOT_READY_MESSAGE);
    const triangleAt = shown.rendered.indexOf("▲");
    expect.soft(triangleAt, `报错前面有 ▲（这一行渲染出的文字：「${shown.rendered}」）`).toBeGreaterThanOrEqual(0);
    expect.soft(triangleAt, "▲ 在报错文字前面").toBeLessThan(shown.rendered.indexOf(NOT_READY_MESSAGE));
    expect.soft(shown.textColor, "报错文字颜色等于 --color-danger-fg").toBe(shown.dangerFg);
    expect.soft(shown.backgrounds.filter((b) => b.alpha > 0 || b.image !== "none"), "报错这一行从文字到外框背景都透明（不是满红块）").toEqual([]);
    expect.soft(shown.lineCount, "报错文字一行显示").toBe(1);
    const gap = Math.max(0, shown.capsule.top - shown.text.bottom, shown.text.top - shown.capsule.bottom);
    expect.soft(gap, `报错紧挨发话框（上下相距不超过 ${String(NEAR_COMPOSER_PX)}px）`).toBeLessThanOrEqual(NEAR_COMPOSER_PX);
    const sharedWidth = Math.min(shown.text.right, shown.capsule.right) - Math.max(shown.text.left, shown.capsule.left);
    expect.soft(sharedWidth, "报错和发话框左右位置有重叠（在发话框旁边，不在别处）").toBeGreaterThan(0);
  });
});
