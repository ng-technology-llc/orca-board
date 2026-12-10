import type { Page } from "playwright-core";
import { z } from "zod";
import type { InboxCard } from "./board-question-inbox-style-test-fixture.ts";

// #402: what the question page looks like, measured in the real browser as a person meets it. Elements are
// found only by data-testid; everything else (heads, option areas) is derived from geometry and DOM nesting.

// Shared in-page helpers. "Shown" = not display:none / visibility:hidden / opacity 0 / clipped away (a visually
// hidden screen-reader span) and at least 2×2 px. `pieces(root)` = the text a person sees inside root, in
// reading order, including ::before / ::after content, each with its color and whether it sits in a button.
const PAGE_HELPERS = `
  const byTestId = (id, scope) => {
    const el = (scope ?? document).querySelector('[data-testid=' + JSON.stringify(id) + ']');
    if (el === null) throw new Error("nothing on the page has data-testid " + id);
    return el;
  };
  const shown = (el) => {
    for (let a = el; a !== null; a = a.parentElement) {
      const s = getComputedStyle(a);
      if (s.display === "none" || s.opacity === "0" || (s.clip !== "auto" && s.clip !== "") || s.clipPath !== "none") return false;
    }
    if (getComputedStyle(el).visibility !== "visible") return false;
    const r = el.getBoundingClientRect();
    return r.width >= 2 && r.height >= 2;
  };
  const pieces = (root) => {
    const out = [];
    const pseudo = (el, which, inButton) => {
      const s = getComputedStyle(el, which);
      if (s.content.startsWith('"') && s.content.length > 2) out.push({ text: s.content.slice(1, -1), color: s.color, inButton });
    };
    const walk = (el, inButton) => {
      if (!shown(el)) return;
      const button = inButton || (el !== root && (el.tagName === "BUTTON" || el.tagName === "A" || el.getAttribute("role") === "button"));
      pseudo(el, "::before", button);
      for (const child of el.childNodes) {
        if (child.nodeType === Node.TEXT_NODE && child.data.trim() !== "") out.push({ text: child.data, color: getComputedStyle(el).color, inButton: button });
        else if (child.nodeType === Node.ELEMENT_NODE) walk(child, button);
      }
      pseudo(el, "::after", button);
    };
    walk(root, false);
    return out;
  };
  const box = (el) => {
    const r = el.getBoundingClientRect();
    return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
  };
  const px = (value) => Number.parseFloat(value) || 0;
  const transparent = (s) => /^rgba\\(.*,\\s*0\\)$/u.test(s.backgroundColor) || s.backgroundColor === "transparent";
`;

/** A design token as the browser draws it as a color (`rgb(...)`); fails when the page has no such token. */
export async function readTokenColor(page: Page, token: string): Promise<string> {
  const raw: unknown = await page.evaluate(`(() => {
    const declared = getComputedStyle(document.documentElement).getPropertyValue(${JSON.stringify(token)}).trim();
    if (declared === "") throw new Error("the page's :root has no ${token}");
    const probe = document.createElement("span");
    probe.style.color = "var(${token})";
    document.body.append(probe);
    const color = getComputedStyle(probe).color;
    probe.remove();
    return color;
  })()`);
  return z.string().parse(raw);
}

const ReadingColumnSchema = z.object({
  listWidth: z.number(),
  leftGap: z.number(),
  rightGap: z.number(),
  viewBorders: z.array(z.number()),
});
export type ReadingColumn = z.infer<typeof ReadingColumnSchema>;

/**
 * The question list (`question-groups`) against the main-area container (`question-inbox-view`): its width,
 * and the free space left and right of it inside the area it scrolls in (the innermost scrolling box between
 * them, its scrollbar excluded; the container itself when nothing in between scrolls).
 */
export async function readReadingColumn(page: Page): Promise<ReadingColumn> {
  const raw: unknown = await page.evaluate(`(() => {${PAGE_HELPERS}
    const view = byTestId("question-inbox-view");
    const list = byTestId("question-groups", view);
    let area = view;
    for (let a = list.parentElement; a !== null && a !== view; a = a.parentElement) {
      if (/auto|scroll/u.test(getComputedStyle(a).overflowY)) { area = a; break; }
    }
    const areaLeft = area.getBoundingClientRect().left + area.clientLeft;
    const areaRight = areaLeft + area.clientWidth;
    const l = box(list);
    const s = getComputedStyle(view);
    return {
      listWidth: l.width, leftGap: l.left - areaLeft, rightGap: areaRight - l.right,
      viewBorders: [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth].map(px),
    };
  })()`);
  return ReadingColumnSchema.parse(raw);
}

const HeadItemSchema = z.object({ what: z.string(), top: z.number(), bottom: z.number() });
const CardHeadSchema = z.object({
  text: z.string(),
  items: z.array(HeadItemSchema),
  headRight: z.number(),
  headBorderRight: z.number(),
  headPaddingRight: z.number(),
  waitingTimeRight: z.number(),
});
export type CardHead = z.infer<typeof CardHeadSchema>;

/**
 * A card's head: the largest box inside the card that holds the card's (single) waiting time but nothing of
 * the card's body (`card.bodyTestId`). Items are every shown text line box in it plus every shown text-less
 * mark (svg / img / painted box or ::before glyph); the waiting time's right edge is its glyphs' right edge
 * plus its own box's right padding (so a pill counts by its outline).
 */
export async function readCardHead(page: Page, card: InboxCard, waitingTime: RegExp): Promise<CardHead> {
  const raw: unknown = await page.evaluate(`(() => {${PAGE_HELPERS}
    const card = byTestId(${JSON.stringify(`question-card-${card.id}`)});
    const body = byTestId(${JSON.stringify(card.bodyTestId)}, card);
    const waiting = new RegExp(${JSON.stringify(waitingTime.source)}, "u");
    const hits = [];
    const walker = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n !== null; n = walker.nextNode()) {
      const m = n.parentElement !== null && shown(n.parentElement) ? waiting.exec(n.data) : null;
      if (m !== null) hits.push({ node: n, start: m.index, end: m.index + m[0].length });
    }
    if (hits.length !== 1) throw new Error("card ${card.id}: expected one shown waiting time, found " + hits.length);
    const hit = hits[0];
    let head = hit.node.parentElement;
    if (head.contains(body)) throw new Error("card ${card.id}: the waiting time sits in the card body");
    while (head.parentElement !== card && head.parentElement !== null && !head.parentElement.contains(body)) head = head.parentElement;

    const items = [];
    const texts = document.createTreeWalker(head, NodeFilter.SHOW_TEXT);
    for (let n = texts.nextNode(); n !== null; n = texts.nextNode()) {
      if (n.parentElement === null || !shown(n.parentElement) || n.data.trim() === "") continue;
      const range = document.createRange();
      range.selectNodeContents(n);
      for (const r of range.getClientRects()) if (r.width >= 1 && r.height >= 1) items.push({ what: n.data.trim(), top: r.top, bottom: r.bottom });
    }
    for (const el of head.querySelectorAll("*")) {
      const svg = el.closest("svg");
      if ((svg !== null && svg !== el) || !shown(el) || el.textContent.trim() !== "") continue;
      const s = getComputedStyle(el);
      const glyph = getComputedStyle(el, "::before").content;
      const painted = svg === el || el.tagName === "IMG" || !transparent(s) || px(s.borderTopWidth) + px(s.borderBottomWidth) > 0 || glyph.startsWith('"');
      if (painted) items.push({ what: "<" + el.tagName.toLowerCase() + ">", top: el.getBoundingClientRect().top, bottom: el.getBoundingClientRect().bottom });
    }

    const range = document.createRange();
    range.setStart(hit.node, hit.start);
    range.setEnd(hit.node, hit.end);
    const glyphs = Array.from(range.getClientRects());
    const host = hit.node.parentElement;
    const hostStyle = getComputedStyle(host);
    const glyphRight = glyphs[glyphs.length - 1].right + px(hostStyle.paddingRight) + px(hostStyle.borderRightWidth);
    const headStyle = getComputedStyle(head);
    return {
      text: pieces(head).map((p) => p.text).join(" "),
      items,
      headRight: head.getBoundingClientRect().right,
      headBorderRight: px(headStyle.borderRightWidth),
      headPaddingRight: px(headStyle.paddingRight),
      waitingTimeRight: Math.min(host.getBoundingClientRect().right, glyphRight),
    };
  })()`);
  return CardHeadSchema.parse(raw);
}

const OptionSchema = z.object({
  width: z.number(),
  areaContentWidth: z.number(),
  background: z.string(),
  borderWidths: z.array(z.number()),
  borderColors: z.array(z.string()),
  shownText: z.string(),
});
export type OptionLook = z.infer<typeof OptionSchema>;

/**
 * One option (`optionTestId`) of an AskUserQuestion item: its drawn width against the content width of the
 * option area (the smallest box holding all of `itemOptionTestIds`), its background and four borders, and
 * the text a person sees in it.
 */
export async function readOption(page: Page, optionTestId: string, itemOptionTestIds: readonly string[]): Promise<OptionLook> {
  const raw: unknown = await page.evaluate(`(() => {${PAGE_HELPERS}
    const option = byTestId(${JSON.stringify(optionTestId)});
    const all = ${JSON.stringify(itemOptionTestIds)}.map((id) => byTestId(id));
    let area = all[0].parentElement;
    while (area !== null && !all.every((el) => area.contains(el))) area = area.parentElement;
    if (area === null) throw new Error("the options share no box");
    const a = getComputedStyle(area);
    const s = getComputedStyle(option);
    return {
      width: option.getBoundingClientRect().width,
      areaContentWidth: area.clientWidth - px(a.paddingLeft) - px(a.paddingRight),
      background: s.backgroundColor,
      borderWidths: [s.borderTopWidth, s.borderRightWidth, s.borderBottomWidth, s.borderLeftWidth].map(px),
      borderColors: [s.borderTopColor, s.borderRightColor, s.borderBottomColor, s.borderLeftColor],
      shownText: pieces(option).map((p) => p.text.trim()).join(" "),
    };
  })()`);
  return OptionSchema.parse(raw);
}

const NoticeSchema = z.object({
  pieces: z.array(z.object({ text: z.string(), color: z.string(), inButton: z.boolean() })),
  painted: z.array(z.string()),
});
export type NoticeLook = z.infer<typeof NoticeSchema>;

/**
 * An error notice (`testId`): the pieces of text a person sees in it (see PAGE_HELPERS), and every shown box
 * in it outside buttons — the notice itself included — that paints a background (color or image).
 */
export async function readNotice(page: Page, testId: string): Promise<NoticeLook> {
  const raw: unknown = await page.evaluate(`(() => {${PAGE_HELPERS}
    const notice = byTestId(${JSON.stringify(testId)});
    const painted = [notice, ...notice.querySelectorAll("*")]
      .filter((el) => shown(el) && el.closest("button, a, [role=button]") === null)
      .filter((el) => { const s = getComputedStyle(el); return !transparent(s) || s.backgroundImage !== "none"; })
      .map((el) => "<" + el.tagName.toLowerCase() + "> " + getComputedStyle(el).backgroundColor + " " + getComputedStyle(el).backgroundImage);
    return { pieces: pieces(notice), painted };
  })()`);
  return NoticeSchema.parse(raw);
}
