import type { Page } from "playwright-core";
import { expect, it } from "vitest";
import { z } from "zod";
import { setSidebarWidth } from "../board-status-dots-measure-test-fixture.ts";
import { terminalId, withDotBoard, type DotTerminal } from "../board-status-dots-test-fixture.ts";

// #472 review round 2: verify that at the narrowest visible width of a sidebar
// role tag (80px name slot), Chinese ("审查", "负责人") and wide-letter
// ("manager", "debugger") role tags keep nameWidth >= 48px and fit either the
// full label or at least "<first char>…" without clipping the ellipsis, and
// hide cleanly once the name slot drops below the 79px threshold.
const LONG_SUFFIX = "-long-agent-name-for-ellipsis-check";
const TARGETS: readonly DotTerminal[] = [
  { address: "t3", name: `alpha${LONG_SUFFIX}`, status: "idle", parent: "t2", labels: { role: "reviewer" } },
  { address: "t4", name: `bravo${LONG_SUFFIX}`, status: "idle", parent: "t2", labels: { role: "lead" } },
  { address: "t5", name: `charlie${LONG_SUFFIX}`, status: "idle", parent: "t2", labels: { role: "manager" } },
  { address: "t6", name: `delta${LONG_SUFFIX}`, status: "idle", parent: "t2", labels: { role: "debugger" } },
];
const TERMINALS: readonly DotTerminal[] = [
  { address: "t1", name: "opener-claude", status: "idle" },
  { address: "t2", name: "mid-claude", status: "idle", parent: "t1" },
  ...TARGETS,
];

const TagEllipsisSchema = z.object({
  text: z.string(),
  slotWidth: z.number(),
  nameWidth: z.number(),
  tagWidth: z.number(),
  contentWidth: z.number(),
  scrollWidth: z.number(),
  clientWidth: z.number(),
  fullWidth: z.number(),
  firstPlusEllipsisWidth: z.number(),
  ellipsisWidth: z.number(),
});
type TagEllipsisMeasure = z.infer<typeof TagEllipsisSchema>;

const READ_TAG_ELLIPSIS = `(id) => {
  const row = document.querySelector('aside.board-sidebar [role="treeitem"][data-terminal-id="' + id + '"]');
  if (row === null) throw new Error("Row not found: " + id);
  const slot = row.querySelector(".agent-name-content");
  const name = row.querySelector(".agent-name-main");
  const tag = row.querySelector('[data-label-key="role"]');
  if (slot === null || name === null || tag === null) throw new Error("Missing row parts: " + id);
  const style = getComputedStyle(tag);
  const text = (tag.textContent ?? "").trim();
  const padX = Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight);
  const probe = document.createElement("span");
  probe.style.font = style.font;
  probe.style.whiteSpace = "nowrap";
  probe.style.position = "absolute";
  probe.style.visibility = "hidden";
  document.body.appendChild(probe);
  const widthOf = (sample) => {
    probe.textContent = sample;
    return probe.getBoundingClientRect().width;
  };
  const firstChar = Array.from(text)[0] ?? "";
  const fullWidth = widthOf(text);
  const firstPlusEllipsisWidth = widthOf(firstChar + "\\u2026");
  const ellipsisWidth = widthOf("\\u2026");
  probe.remove();
  return {
    text,
    slotWidth: slot.getBoundingClientRect().width,
    nameWidth: name.getBoundingClientRect().width,
    tagWidth: tag.getBoundingClientRect().width,
    contentWidth: tag.clientWidth - padX,
    scrollWidth: tag.scrollWidth,
    clientWidth: tag.clientWidth,
    fullWidth,
    firstPlusEllipsisWidth,
    ellipsisWidth,
  };
}`;

async function measureRoleTag(page: Page, address: string): Promise<TagEllipsisMeasure> {
  const raw: unknown = await page.evaluate(`(${READ_TAG_ELLIPSIS})(${JSON.stringify(terminalId(address))})`);
  return TagEllipsisSchema.parse(raw);
}

it("#472 审查：中英文左栏角色标签（「审查」「负责人」「manager」「debugger」）在 80px 窄槽保住名字 >= 48px 且显示全字或首字加完整省略号，窄于阈值时隐藏", async () => {
  const verified: string[] = [];
  await withDotBoard(TERMINALS, { locales: ["zh-CN", "en"], openByName: "opener-claude" }, async ({ page }, locale) => {
    await expect.poll(async () => page.locator('aside.board-sidebar [role="treeitem"][data-terminal-id]').count(), {
      message: `${locale}：左栏 6 行都在`, timeout: 5_000,
    }).toBe(TERMINALS.length);

    await setSidebarWidth(page, 300);
    const baseline = await measureRoleTag(page, "t5");
    for (const [label, sidebarWidth] of [
      ["80px", Math.ceil(300 - (baseline.slotWidth - 80))],
      ["79.5px", 300 - (baseline.slotWidth - 79.5)],
    ] as const) {
      await setSidebarWidth(page, sidebarWidth);

      for (const target of TARGETS) {
        const m = await measureRoleTag(page, target.address);
        const ctx = `${locale} ${label} ${target.address}(${m.text})`;
        expect(m.nameWidth, `${ctx} 名字宽度 >= 48px`).toBeGreaterThanOrEqual(48);
        expect(m.tagWidth, `${ctx} ${label} 槽下角色标签可见`).toBeGreaterThan(0);
        expect(m.contentWidth, `${ctx} 内容区足以容纳省略号`).toBeGreaterThanOrEqual(m.ellipsisWidth - 0.5);
        const fitsFull = m.scrollWidth <= m.clientWidth;
        const fitsFirstPlusEllipsis = m.contentWidth >= m.firstPlusEllipsisWidth - 0.5;
        expect(
          fitsFull || fitsFirstPlusEllipsis,
          `${ctx} 最窄时须完整显示全字或「首字＋…」（contentWidth=${String(m.contentWidth)}, full=${String(m.fullWidth)}, first+…=${String(m.firstPlusEllipsisWidth)}）`,
        ).toBe(true);
      }
    }

    await setSidebarWidth(page, Math.floor(300 - (baseline.slotWidth - 78)));
    for (const target of TARGETS) {
      const hidden = await measureRoleTag(page, target.address);
      expect(hidden.tagWidth, `${locale} 78px ${target.address} 窄于阈值时隐藏角色标签`).toBe(0);
      expect(hidden.nameWidth, `${locale} 78px ${target.address} 隐藏标签后名字 >= 48px`).toBeGreaterThanOrEqual(48);
    }
    verified.push(locale);
  });
  expect(verified, "中英文都量过").toEqual(["zh-CN", "en"]);
});
