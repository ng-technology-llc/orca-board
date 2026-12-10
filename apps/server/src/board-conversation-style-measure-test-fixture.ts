import type { Page } from "playwright-core";
import { z } from "zod";

// #400: what the conversation area looks like, measured in the browser as a person meets it. Nothing here
// depends on class names or component structure:
// - a "block" is any `[data-testid^="block-"]` inside `[data-testid="conversation-view"]` (owner message, AI reply,
//   thinking, tool call, divider, unreadable);
// - the content column is the box that just holds all blocks (their union);
// - the scroll area is the nearest scrolling ancestor of the blocks; the main area is the conversation view's
//   inner (padding) box;
// - a bubble is the element nearest a message's text (inside its block) that paints a background;
// - a token value is what the page root resolves `var(--name)` to ("" when the token does not exist).
const HELPERS = `
  const boxOf = (el) => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
  const conversation = () => { const v = document.querySelector('[data-testid="conversation-view"]'); if (v === null) throw new Error("no conversation view"); return v; };
  const allBlocks = () => Array.from(conversation().querySelectorAll('[data-testid^="block-"]'));
  const blocksOf = (kind) => allBlocks().filter((b) => b.getAttribute("data-testid").startsWith("block-" + kind + "-"));
  const scrollAreaOf = (el) => {
    for (let a = el.parentElement; a !== null; a = a.parentElement) {
      const oy = getComputedStyle(a).overflowY;
      if (oy === "auto" || oy === "scroll") return a;
    }
    throw new Error("the blocks have no scrolling ancestor");
  };
  const clientBox = (el) => { const r = el.getBoundingClientRect(); const left = r.left + el.clientLeft; const top = r.top + el.clientTop; return { left, top, right: left + el.clientWidth, bottom: top + el.clientHeight }; };
  const unionOf = (els) => {
    const boxes = els.map(boxOf);
    const left = Math.min(...boxes.map((b) => b.left)); const right = Math.max(...boxes.map((b) => b.right));
    const top = Math.min(...boxes.map((b) => b.top)); const bottom = Math.max(...boxes.map((b) => b.bottom));
    return { left, top, right, bottom, width: right - left, height: bottom - top };
  };
  const isClear = (color) => color === "transparent" || /^rgba\\(.*,\\s*0\\)$/.test(color);
  const sides = ["Top", "Right", "Bottom", "Left"];
  const borderWidths = (el) => { const s = getComputedStyle(el); return sides.map((k) => parseFloat(s["border" + k + "Width"]) || 0); };
  const describe = (el) => el.tagName + (el.getAttribute("data-testid") ? "[" + el.getAttribute("data-testid") + "]" : "") + "." + Array.from(el.classList).join(".");
  const subtree = (root) => [root, ...Array.from(root.querySelectorAll("*"))];
  const bordered = (root) => subtree(root).filter((el) => borderWidths(el).some((w) => w > 0)).map((el) => describe(el) + " border " + borderWidths(el).join("/"));
  const painted = (root) => subtree(root).filter((el) => !isClear(getComputedStyle(el).backgroundColor)).map((el) => describe(el) + " background " + getComputedStyle(el).backgroundColor);
  const hiddenHost = (el) => {
    if (getComputedStyle(el).visibility !== "visible") return true;
    for (let a = el; a !== null; a = a.parentElement) {
      const s = getComputedStyle(a);
      if (s.display === "none" || s.opacity === "0" || (s.clip !== "auto" && s.clip !== "") || s.clipPath !== "none") return true;
    }
    return false;
  };
  // A text fragment's box after clipping by every ancestor that hides its overflow (scrolling ancestors excluded:
  // what they cut can be scrolled into view).
  const shown = (host, r) => {
    let l = r.left; let t = r.top; let rt = r.right; let b = r.bottom;
    for (let a = host; a !== null && a !== document.documentElement; a = a.parentElement) {
      const s = getComputedStyle(a); const ab = a.getBoundingClientRect();
      if (s.overflowX === "hidden" || s.overflowX === "clip") { l = Math.max(l, ab.left); rt = Math.min(rt, ab.right); }
      if (s.overflowY === "hidden" || s.overflowY === "clip") { t = Math.max(t, ab.top); b = Math.min(b, ab.bottom); }
    }
    return { left: l, top: t, right: rt, bottom: b, width: Math.max(0, rt - l), height: Math.max(0, b - t) };
  };
  const visibleTexts = (root) => {
    const out = [];
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const host = node.parentElement;
      if (host === null || node.data.trim() === "" || hiddenHost(host)) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const rects = Array.from(range.getClientRects()).map((r) => shown(host, r)).filter((r) => r.width >= 2 && r.height >= 2);
      if (rects.length > 0) out.push({ text: node.data.trim(), host, rects });
    }
    return out;
  };
  const longestText = (root) => {
    const texts = visibleTexts(root);
    if (texts.length === 0) throw new Error("no visible text in " + describe(root));
    return texts.reduce((a, b) => (b.text.length > a.text.length ? b : a));
  };
  const bubbleOf = (block) => {
    for (let a = longestText(block).host; a !== null; a = a.parentElement) {
      if (!isClear(getComputedStyle(a).backgroundColor)) return a;
      if (a === block) break;
    }
    return null;
  };
  const token = (name, property) => {
    if (getComputedStyle(document.documentElement).getPropertyValue(name).trim() === "") return "";
    const probe = document.createElement("div");
    probe.style.setProperty(property, "var(" + name + ")");
    document.body.appendChild(probe);
    const value = getComputedStyle(probe).getPropertyValue(property);
    probe.remove();
    return value;
  };
`;

/** Runs `body` (a function body that may `await` and `return`) in the page with the helpers above in scope. */
export async function inPage<T extends z.ZodType>(page: Page, body: string, schema: T): Promise<z.infer<T>> {
  return schema.parse(await page.evaluate(`(async () => {${HELPERS}\n${body}\n})()`));
}

const BoxSchema = z.object({ left: z.number(), top: z.number(), right: z.number(), bottom: z.number(), width: z.number(), height: z.number() });
export const EdgesSchema = z.object({ left: z.number(), top: z.number(), right: z.number(), bottom: z.number() });

/** Resolved values of root tokens: colors as `rgb(...)`, lengths as `Npx`; "" for a token the page does not define. */
export async function readTokens(page: Page, colors: readonly string[], lengths: readonly string[]): Promise<Readonly<Record<string, string>>> {
  return inPage(page, `
    const out = {};
    for (const name of ${JSON.stringify(colors)}) out[name] = token(name, "background-color");
    for (const name of ${JSON.stringify(lengths)}) out[name] = token(name, "border-top-left-radius");
    return out;
  `, z.record(z.string(), z.string()));
}

const ReadingColumnSchema = z.object({
  content: BoxSchema,
  scrollClient: EdgesSchema,
  scrollRight: z.number(),
  scrollable: z.boolean(),
  mainInnerRight: z.number(),
});
export type ReadingColumn = z.infer<typeof ReadingColumnSchema>;

/** The content column (union of all blocks), the scroll area and the main area's inner right edge. */
export async function measureReadingColumn(page: Page): Promise<ReadingColumn> {
  return inPage(page, `
    const blocks = allBlocks();
    const scroll = scrollAreaOf(blocks[0]);
    return {
      content: unionOf(blocks), scrollClient: clientBox(scroll), scrollRight: scroll.getBoundingClientRect().right,
      scrollable: scroll.scrollHeight > scroll.clientHeight, mainInnerRight: clientBox(conversation()).right,
    };
  `, ReadingColumnSchema);
}

const AssistantLookSchema = z.array(z.object({ id: z.string(), bordered: z.array(z.string()), painted: z.array(z.string()) }));

/** Every AI reply: its elements that have a border, and those that paint a background. */
export async function readAssistantReplies(page: Page): Promise<z.infer<typeof AssistantLookSchema>> {
  return inPage(page, `
    return blocksOf("assistant").map((b) => ({ id: b.getAttribute("data-testid"), bordered: bordered(b), painted: painted(b) }));
  `, AssistantLookSchema);
}

const OwnerBubbleSchema = z.object({
  id: z.string(),
  bordered: z.array(z.string()),
  bubble: z.object({
    box: BoxSchema,
    background: z.string(),
    radius: z.object({ topLeft: z.string(), topRight: z.string(), bottomRight: z.string(), bottomLeft: z.string() }),
  }).nullable(),
});
const OwnerBubblesSchema = z.object({ column: BoxSchema, owners: z.array(OwnerBubbleSchema) });
export type OwnerBubbles = z.infer<typeof OwnerBubblesSchema>;

/** Every owner message: its bubble (box, background, corner radii) and its elements that have a border. */
export async function readOwnerBubbles(page: Page): Promise<OwnerBubbles> {
  return inPage(page, `
    const owners = blocksOf("owner").map((b) => {
      b.scrollIntoView({ block: "center", behavior: "instant" });
      const bubble = bubbleOf(b);
      const s = bubble === null ? null : getComputedStyle(bubble);
      return {
        id: b.getAttribute("data-testid"), bordered: bordered(b),
        bubble: bubble === null ? null : {
          box: boxOf(bubble), background: s.backgroundColor,
          radius: { topLeft: s.borderTopLeftRadius, topRight: s.borderTopRightRadius, bottomRight: s.borderBottomRightRadius, bottomLeft: s.borderBottomLeftRadius },
        },
      };
    });
    return { column: unionOf(allBlocks()), owners };
  `, OwnerBubblesSchema);
}

const MessageTextsSchema = z.array(z.object({ id: z.string(), speaker: z.enum(["owner", "assistant"]), visibleText: z.string() }));

/** The text a person can see in each owner message and AI reply (each scrolled into view first). */
export async function readVisibleMessageTexts(page: Page): Promise<z.infer<typeof MessageTextsSchema>> {
  return inPage(page, `
    return [...blocksOf("owner"), ...blocksOf("assistant")].map((b) => {
      b.scrollIntoView({ block: "center", behavior: "instant" });
      const id = b.getAttribute("data-testid");
      return { id, speaker: id.startsWith("block-owner-") ? "owner" : "assistant", visibleText: visibleTexts(b).map((t) => t.text).join(" | ") };
    });
  `, MessageTextsSchema);
}

const DeliverySchema = z.array(z.object({
  id: z.string(),
  text: z.string(),
  color: z.string(),
  insideBubble: z.boolean(),
  badge: BoxSchema,
  bubble: BoxSchema.nullable(),
  nextBlockTop: z.number().nullable(),
  painted: z.array(z.string()),
}));
export type DeliveryLook = z.infer<typeof DeliverySchema>[number];

/**
 * Every delivery state (`delivery-badge-<id>`, in page order) with its owner message `block-owner-<id>`: where it
 * sits against the message's bubble and the next block, its text color, and anything around it that paints a
 * background (itself, its children, and its ancestors up to the message block).
 */
export async function readDeliveryStates(page: Page): Promise<readonly DeliveryLook[]> {
  return inPage(page, `
    const blocks = allBlocks();
    return Array.from(conversation().querySelectorAll('[data-testid^="delivery-badge-"]')).map((badge) => {
      const id = badge.getAttribute("data-testid").slice("delivery-badge-".length);
      const block = conversation().querySelector('[data-testid="block-owner-' + id + '"]');
      if (block === null) throw new Error("delivery state " + id + " has no owner message block");
      block.scrollIntoView({ block: "center", behavior: "instant" });
      const bubble = bubbleOf(block);
      const next = blocks[blocks.indexOf(block) + 1] ?? null;
      const ancestors = [];
      for (let a = badge.parentElement; a !== null && block.contains(a); a = a.parentElement) ancestors.push(a);
      const text = visibleTexts(badge)[0] ?? null;
      return {
        id, text: badge.textContent.trim(), color: getComputedStyle(text === null ? badge : text.host).color,
        insideBubble: bubble !== null && bubble.contains(badge), badge: boxOf(badge), bubble: bubble === null ? null : boxOf(bubble),
        nextBlockTop: next === null ? null : boxOf(next).top,
        painted: [...painted(badge), ...ancestors.filter((a) => !isClear(getComputedStyle(a).backgroundColor)).map((a) => describe(a) + " background " + getComputedStyle(a).backgroundColor)],
      };
    });
  `, DeliverySchema);
}

const UnreadableSchema = z.object({ backgrounds: z.array(z.string()), bordered: z.array(z.string()) });

/** The unreadable segment: every background color painted inside it, and its elements that have a border. */
export async function readUnreadable(page: Page): Promise<z.infer<typeof UnreadableSchema>> {
  return inPage(page, `
    const block = blocksOf("unreadable")[0];
    if (block === undefined) throw new Error("no unreadable segment");
    return { backgrounds: subtree(block).map((el) => getComputedStyle(el).backgroundColor), bordered: bordered(block) };
  `, UnreadableSchema);
}

const FoldedSchema = z.object({ lines: z.number(), texts: z.array(z.string()), fourSided: z.array(z.string()) });

/**
 * A collapsed thinking / tool block (scrolled into view): how many text lines it shows (text fragments that do
 * not share one horizontal band count as separate lines) and its elements boxed by a border on all four sides.
 */
export async function readFolded(page: Page, blockTestId: string): Promise<z.infer<typeof FoldedSchema>> {
  return inPage(page, `
    const block = conversation().querySelector('[data-testid="${blockTestId}"]');
    if (block === null) throw new Error("no ${blockTestId}");
    block.scrollIntoView({ block: "center", behavior: "instant" });
    const texts = visibleTexts(block);
    const rects = texts.flatMap((t) => t.rects).sort((a, b) => a.top - b.top);
    let lines = 0; let bandBottom = -Infinity;
    for (const r of rects) { if (r.top >= bandBottom - 1) { lines += 1; bandBottom = r.bottom; } else bandBottom = Math.max(bandBottom, r.bottom); }
    const fourSided = subtree(block).filter((el) => borderWidths(el).every((w) => w > 0)).map(describe);
    return { lines, texts: texts.map((t) => t.text), fourSided };
  `, FoldedSchema);
}

const ExpandedSchema = z.object({
  lines: z.array(z.object({ where: z.string(), width: z.number(), style: z.string(), visible: z.boolean(), left: z.number() })),
  barStart: z.number(),
  contentStart: z.number(),
});
export type ExpandedLook = z.infer<typeof ExpandedSchema>;

/**
 * An expanded thinking / tool block: the left borders around its content area (the element whose test id starts
 * with `parts.body`, its ancestors inside the block, and its descendants holding the content's first text), where
 * the bar (the element whose test id starts with `parts.toggle`) shows its first visible thing, and where the
 * content's text starts.
 */
export async function readExpanded(page: Page, blockTestId: string, parts: { readonly toggle: string; readonly body: string }): Promise<ExpandedLook> {
  return inPage(page, `
    const block = conversation().querySelector('[data-testid="${blockTestId}"]');
    const toggle = block?.querySelector('[data-testid^="${parts.toggle}"]') ?? null;
    const body = block?.querySelector('[data-testid^="${parts.body}"]') ?? null;
    if (block === null || toggle === null || body === null) throw new Error("missing parts of ${blockTestId}");
    block.scrollIntoView({ block: "center", behavior: "instant" });
    const first = visibleTexts(body)[0];
    if (first === undefined) throw new Error("no visible text in the content of ${blockTestId}");
    const around = [body];
    for (let a = body.parentElement; a !== null && a !== block && block.contains(a); a = a.parentElement) around.push(a);
    for (let d = first.host; d !== null && d !== body; d = d.parentElement) around.push(d);
    const lines = around.filter((el) => (parseFloat(getComputedStyle(el).borderLeftWidth) || 0) > 0).map((el) => {
      const s = getComputedStyle(el);
      return { where: describe(el), width: parseFloat(s.borderLeftWidth), style: s.borderLeftStyle, visible: !isClear(s.borderLeftColor), left: boxOf(el).left };
    });
    const barParts = [...Array.from(toggle.querySelectorAll("*")).filter((el) => { const b = boxOf(el); return b.width > 0 && b.height > 0 && !hiddenHost(el); }).map((el) => boxOf(el).left),
      ...visibleTexts(toggle).flatMap((t) => t.rects.map((r) => r.left))];
    return { lines, barStart: Math.min(...barParts), contentStart: Math.min(...first.rects.map((r) => r.left)) };
  `, ExpandedSchema);
}
