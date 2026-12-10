import type { Locator, Page } from "playwright-core";
import { z } from "zod";
import { colorDistance, decodePng, type Image, type Rgb } from "./board-live-terminal-pixels-test-fixture.ts";

// #386: what the left column shows, read from the page as a person (or a screen reader) would meet it.
// "Visible" text is a text node whose box, after clipping by every ancestor's overflow (and not hidden by
// visibility, opacity 0, clip or clip-path, i.e. not a visually-hidden screen-reader span), is at least 2×2 px.
const DOT_PAD_PX = 3;
const MIN_COLOR_GAP = 40;
const MIN_SHAPE_GAP_PX = 4;

const BROWSER_HELPERS = `
  const ownedBy = (row, el) => el.closest('[role="treeitem"]') === row;
  const cut = (r, b, x, y) => ({
    l: x ? Math.max(r.l, b.left) : r.l, r: x ? Math.min(r.r, b.right) : r.r,
    t: y ? Math.max(r.t, b.top) : r.t, b: y ? Math.min(r.b, b.bottom) : r.b,
  });
  const clipped = (start, rect) => {
    let r = { l: rect.left, r: rect.right, t: rect.top, b: rect.bottom };
    for (let a = start; a !== null && a !== document.documentElement; a = a.parentElement) {
      const s = getComputedStyle(a);
      r = cut(r, a.getBoundingClientRect(), s.overflowX !== "visible", s.overflowY !== "visible");
    }
    r = cut(r, { left: 0, top: 0, right: innerWidth, bottom: innerHeight }, true, true);
    return { w: Math.max(0, r.r - r.l), h: Math.max(0, r.b - r.t), l: r.l, t: r.t };
  };
  const hiddenFor = (el) => {
    if (getComputedStyle(el).visibility !== "visible") return true;
    for (let a = el; a !== null; a = a.parentElement) {
      const s = getComputedStyle(a);
      if (s.opacity === "0" || (s.clip !== "auto" && s.clip !== "") || s.clipPath !== "none") return true;
    }
    return false;
  };
  const visibleTexts = (row, skip) => {
    const out = [];
    const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
      const host = node.parentElement;
      if (host === null || !ownedBy(row, host) || node.data.trim() === "" || (skip && skip.contains(host)) || hiddenFor(host)) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const full = range.getBoundingClientRect();
      const seen = clipped(host, full);
      if (seen.w >= 2 && seen.h >= 2) out.push({ text: node.data.trim(), full: full.width, seen });
    }
    return out;
  };
  const ownDots = (row) => Array.from(row.querySelectorAll("[data-status-dot]")).filter((d) => ownedBy(row, d));
`;

const SidebarRowSchema = z.object({ id: z.string(), dots: z.array(z.string()), visibleText: z.array(z.string()) });
export type SidebarRow = z.infer<typeof SidebarRowSchema>;

/** Every terminal row of the left column: its own status dots (values) and its visible own text. */
export async function readSidebarRows(page: Page): Promise<readonly SidebarRow[]> {
  const script = `(() => {${BROWSER_HELPERS}
    return Array.from(document.querySelectorAll('aside.board-sidebar [role="treeitem"][data-terminal-id]')).map((row) => ({
      id: row.getAttribute("data-terminal-id") ?? "",
      dots: ownDots(row).map((d) => d.getAttribute("data-status-dot") ?? ""),
      visibleText: visibleTexts(row, null).map((t) => t.text),
    }));
  })()`;
  return z.array(SidebarRowSchema).parse(await page.evaluate(script));
}

const RowMeasureSchema = z.object({
  level: z.number().nullable(),
  rowHeight: z.number(),
  dotCount: z.number(),
  dotWidth: z.number(),
  dotHeight: z.number(),
  dotShownWidth: z.number(),
  dotShownHeight: z.number(),
  textOverDotPx: z.number(),
  nameFullWidth: z.number(),
  nameShownWidth: z.number(),
});
export type RowMeasure = z.infer<typeof RowMeasureSchema>;

/** Row height, the dot's drawn size and how much of it shows, and how much of the terminal's name shows. */
export async function measureRow(page: Page, id: string, name: string): Promise<RowMeasure> {
  const script = `(() => {${BROWSER_HELPERS}
    const row = document.querySelector('aside.board-sidebar [role="treeitem"][data-terminal-id="${id}"]');
    if (row === null) throw new Error("no left-column row for ${id}");
    const sidebar = row.closest("aside.board-sidebar").getBoundingClientRect();
    const dots = ownDots(row);
    const dot = dots[0] ?? null;
    const box = dot === null ? null : dot.getBoundingClientRect();
    const shown = dot === null ? { w: 0, h: 0 } : clipped(dot.parentElement, {
      left: Math.max(box.left, sidebar.left), right: Math.min(box.right, sidebar.right), top: box.top, bottom: box.bottom,
    });
    const texts = visibleTexts(row, dot);
    const overlap = (s) => box === null ? 0 : Math.max(0, Math.min(s.l + s.w, box.right) - Math.max(s.l, box.left)) * Math.max(0, Math.min(s.t + s.h, box.bottom) - Math.max(s.t, box.top));
    const names = texts.filter((t) => t.text === ${JSON.stringify(name)}).sort((p, q) => q.seen.w - p.seen.w);
    const level = Number.parseInt(row.getAttribute("aria-level") ?? "", 10);
    return {
      level: Number.isInteger(level) ? level : null, rowHeight: row.getBoundingClientRect().height, dotCount: dots.length,
      dotWidth: box === null ? 0 : box.width, dotHeight: box === null ? 0 : box.height, dotShownWidth: shown.w, dotShownHeight: shown.h,
      textOverDotPx: texts.reduce((sum, t) => sum + overlap(t.seen), 0),
      nameFullWidth: names[0]?.full ?? 0, nameShownWidth: names[0]?.seen.w ?? 0,
    };
  })()`;
  return RowMeasureSchema.parse(await page.evaluate(script));
}

export async function setSidebarWidth(page: Page, widthPx: number): Promise<void> {
  await page.evaluate(`(() => {
    const workspace = document.querySelector('[data-testid="board-workspace"]');
    if (workspace === null) throw new Error("the board is not in its sidebar + detail layout");
    workspace.style.gridTemplateColumns = "${String(widthPx)}px minmax(0, 1fr)";
  })()`);
}

/** A dot as drawn: its ink cropped to the ink's bounding box (ink = at least half as far from the background as the strongest pixel). */
export interface DotPicture {
  readonly width: number;
  readonly height: number;
  readonly ink: readonly boolean[];
  readonly strongest: Rgb;
}

function edgeBackground(img: Image): Rgb {
  const counts = new Map<string, { color: Rgb; n: number }>();
  for (let x = 0; x < img.width; x += 1) {
    for (const y of [0, img.height - 1]) {
      const color = img.pixel(x, y);
      const entry = counts.get(color.join(",")) ?? { color, n: 0 };
      entry.n += 1;
      counts.set(color.join(","), entry);
    }
  }
  return [...counts.values()].sort((p, q) => q.n - p.n)[0]?.color ?? [255, 255, 255];
}

function strongestPixel(img: Image, bg: Rgb): Rgb {
  let best: Rgb = bg;
  for (let y = 0; y < img.height; y += 1) {
    for (let x = 0; x < img.width; x += 1) if (colorDistance(img.pixel(x, y), bg) > colorDistance(best, bg)) best = img.pixel(x, y);
  }
  return best;
}

/** Screenshots the dot (padded by 3px, animations stopped) and returns its ink; an invisible dot gives 0×0. */
export async function pictureOfDot(page: Page, dot: Locator): Promise<DotPicture> {
  const box = await dot.boundingBox();
  if (box === null) return { width: 0, height: 0, ink: [], strongest: [0, 0, 0] };
  const x = Math.max(0, Math.floor(box.x) - DOT_PAD_PX);
  const y = Math.max(0, Math.floor(box.y) - DOT_PAD_PX);
  const clip = { x, y, width: Math.ceil(box.x + box.width) + DOT_PAD_PX - x, height: Math.ceil(box.y + box.height) + DOT_PAD_PX - y };
  const img = decodePng(await page.screenshot({ clip, animations: "disabled" }));
  const bg = edgeBackground(img);
  const strongest = strongestPixel(img, bg);
  const contrast = colorDistance(strongest, bg);
  const inked = (px: number, py: number): boolean => contrast >= 30 && colorDistance(img.pixel(px, py), bg) >= contrast / 2;
  const xs: number[] = [];
  const ys: number[] = [];
  for (let py = 0; py < img.height; py += 1) {
    for (let px = 0; px < img.width; px += 1) if (inked(px, py)) { xs.push(px); ys.push(py); }
  }
  if (xs.length === 0) return { width: 0, height: 0, ink: [], strongest };
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const ink: boolean[] = [];
  for (let py = y0; py <= y1; py += 1) for (let px = x0; px <= x1; px += 1) ink.push(inked(px, py));
  return { width: x1 - x0 + 1, height: y1 - y0 + 1, ink, strongest };
}

const inkAt = (p: DotPicture, x: number, y: number): boolean =>
  x >= 0 && y >= 0 && x < p.width && y < p.height && p.ink[y * p.width + x] === true;

/** Whether the middle of the dot is inked (filled) or not (a ring / outline). */
function centerInked(p: DotPicture): boolean {
  const xs = [Math.floor((p.width - 1) / 2), Math.ceil((p.width - 1) / 2)];
  const ys = [Math.floor((p.height - 1) / 2), Math.ceil((p.height - 1) / 2)];
  const cells = ys.flatMap((y) => xs.map((x) => inkAt(p, x, y)));
  return cells.filter(Boolean).length * 2 >= cells.length;
}

function shapeGapPx(a: DotPicture, b: DotPicture): number {
  const dx = Math.round((a.width - b.width) / 2);
  const dy = Math.round((a.height - b.height) / 2);
  let gap = 0;
  for (let y = 0; y < a.height; y += 1) for (let x = 0; x < a.width; x += 1) if (inkAt(a, x, y) !== inkAt(b, x - dx, y - dy)) gap += 1;
  return gap;
}

export interface DotDifference {
  /** The ink colors differ clearly. */
  readonly color: boolean;
  /** One is filled in the middle, the other is not. */
  readonly fill: boolean;
  /** Same size (±1px) but a different outline: shape or border thickness (at least 4 px of ink differ). */
  readonly outline: boolean;
  /** Different size (more than 1px). */
  readonly size: boolean;
}

export function compareDots(a: DotPicture, b: DotPicture): DotDifference {
  const sameSize = Math.abs(a.width - b.width) <= 1 && Math.abs(a.height - b.height) <= 1;
  return {
    color: colorDistance(a.strongest, b.strongest) > MIN_COLOR_GAP,
    fill: a.width > 0 && b.width > 0 && centerInked(a) !== centerInked(b),
    outline: sameSize && a.width > 0 && shapeGapPx(a, b) >= MIN_SHAPE_GAP_PX,
    size: !sameSize,
  };
}
