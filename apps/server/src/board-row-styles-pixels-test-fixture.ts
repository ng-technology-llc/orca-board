import type { Page } from "playwright-core";
import { colorDistance, decodePng, dominantColor, type Image } from "./board-live-terminal-pixels-test-fixture.ts";
import type { Box, RowLook } from "./board-row-styles-measure-test-fixture.ts";

// #399: what is drawn, read from screenshots (animations stopped). "Ink" is a pixel at least half as far from
// the background (the most common color of the shot) as the farthest pixel, and at least MIN_CONTRAST away.
const MIN_CONTRAST = 20;
const ALIGN_PX = 1;

interface Shot {
  readonly img: Image;
  readonly ink: (x: number, y: number) => boolean;
}

async function shoot(page: Page, left: number, top: number, right: number, bottom: number): Promise<Shot & { readonly x: number; readonly y: number }> {
  const x = Math.max(0, Math.floor(left));
  const y = Math.max(0, Math.floor(top));
  const clip = { x, y, width: Math.max(1, Math.ceil(right) - x), height: Math.max(1, Math.ceil(bottom) - y) };
  const img = decodePng(await page.screenshot({ clip, animations: "disabled" }));
  const bg = dominantColor(img);
  let far = 0;
  for (let py = 0; py < img.height; py += 1) for (let px = 0; px < img.width; px += 1) far = Math.max(far, colorDistance(img.pixel(px, py), bg));
  const ink = (px: number, py: number): boolean =>
    far >= MIN_CONTRAST && px >= 0 && py >= 0 && px < img.width && py < img.height && colorDistance(img.pixel(px, py), bg) >= far / 2;
  return { img, ink, x, y };
}

export interface LineCrossing {
  /** Page x of a vertical line running through the upper row (at 25% and 75% of its height). */
  readonly x: number;
  /** Longest run of pixels without that line between 75% of the upper row and 25% of the lower row. */
  readonly gapPx: number;
}

/** Vertical tree lines that run through `upper` (left of both rows' text) and how they continue into `lower`. */
export async function lineCrossings(page: Page, upper: RowLook, lower: RowLook): Promise<readonly LineCrossing[]> {
  const right = Math.min(upper.textLeft, lower.textLeft) - 1;
  if (right - upper.left < 2) return [];
  const shot = await shoot(page, upper.left, upper.top, right, lower.bottom);
  const at = (pageY: number): number => Math.round(pageY) - shot.y;
  const [a25, a75, b25] = [at(upper.top + upper.height / 4), at(upper.top + (upper.height * 3) / 4), at(lower.top + lower.height / 4)];
  const crossings: LineCrossing[] = [];
  for (let x = 0; x < shot.img.width; x += 1) {
    if (!shot.ink(x, a25) || !shot.ink(x, a75)) continue;
    let gap = 0;
    let run = 0;
    for (let y = a75; y <= b25; y += 1) {
      run = shot.ink(x, y) ? 0 : run + 1;
      gap = Math.max(gap, run);
    }
    crossings.push({ x: shot.x + x, gapPx: gap });
  }
  return crossings;
}

/** An icon as drawn: its ink cropped to the ink's bounding box. */
export interface IconPicture {
  readonly width: number;
  readonly height: number;
  readonly ink: readonly boolean[];
}

/** Screenshots `box` (grown by 1px) and keeps its ink; nothing drawn gives a 0×0 picture. */
export async function pictureOf(page: Page, box: Box): Promise<IconPicture> {
  const shot = await shoot(page, box.left - 1, box.top - 1, box.right + 1, box.bottom + 1);
  const points: { x: number; y: number }[] = [];
  for (let y = 0; y < shot.img.height; y += 1) for (let x = 0; x < shot.img.width; x += 1) if (shot.ink(x, y)) points.push({ x, y });
  if (points.length === 0) return { width: 0, height: 0, ink: [] };
  const x0 = Math.min(...points.map((p) => p.x));
  const y0 = Math.min(...points.map((p) => p.y));
  const width = Math.max(...points.map((p) => p.x)) - x0 + 1;
  const height = Math.max(...points.map((p) => p.y)) - y0 + 1;
  const ink = new Array<boolean>(width * height).fill(false);
  for (const p of points) ink[(p.y - y0) * width + (p.x - x0)] = true;
  return { width, height, ink };
}

const inkOf = (p: IconPicture, x: number, y: number): boolean => x >= 0 && y >= 0 && x < p.width && y < p.height && p.ink[y * p.width + x] === true;

function differingPixels(a: IconPicture, b: IconPicture, ox: number, oy: number): number {
  let differ = 0;
  for (let y = Math.min(0, oy); y < Math.max(a.height, b.height + oy); y += 1) {
    for (let x = Math.min(0, ox); x < Math.max(a.width, b.width + ox); x += 1) if (inkOf(a, x, y) !== inkOf(b, x - ox, y - oy)) differ += 1;
  }
  return differ;
}

function scalePicture(p: IconPicture, width: number, height: number): IconPicture {
  if (p.width === width && p.height === height) return p;
  const ink = new Array<boolean>(width * height).fill(false);
  for (let y = 0; y < height; y += 1) {
    const sy = Math.min(p.height - 1, Math.floor(((y + 0.5) * p.height) / height));
    for (let x = 0; x < width; x += 1) {
      const sx = Math.min(p.width - 1, Math.floor(((x + 0.5) * p.width) / width));
      ink[y * width + x] = inkOf(p, sx, sy);
    }
  }
  return { width, height, ink };
}

/** Share of differing pixels between two pictures normalized to a shared bounding box, nudged up to 1px for the best fit. */
function shapeDistance(a: IconPicture, b: IconPicture): number {
  if (a.width === 0 || b.width === 0) return Number.POSITIVE_INFINITY;
  const [width, height] = [Math.max(a.width, b.width), Math.max(a.height, b.height)];
  const [sa, sb] = [scalePicture(a, width, height), scalePicture(b, width, height)];
  const meanInk = (sa.ink.filter(Boolean).length + sb.ink.filter(Boolean).length) / 2;
  let best = Number.POSITIVE_INFINITY;
  for (let dy = -ALIGN_PX; dy <= ALIGN_PX; dy += 1) {
    for (let dx = -ALIGN_PX; dx <= ALIGN_PX; dx += 1) {
      best = Math.min(best, differingPixels(sa, sb, dx, dy) / meanInk);
    }
  }
  return best;
}

/** The kind whose reference picture is closest in shape (color ignored), with every distance for the report. */
export function nearestKind(picture: IconPicture, references: Readonly<Record<string, IconPicture>>): { readonly kind: string | null; readonly distances: Readonly<Record<string, number>> } {
  let kind: string | null = null;
  let best = Number.POSITIVE_INFINITY;
  const distances: Record<string, number> = {};
  for (const [candidate, reference] of Object.entries(references)) {
    const d = shapeDistance(picture, reference);
    distances[candidate] = Math.round(d * 100) / 100;
    if (d < best) {
      best = d;
      kind = candidate;
    }
  }
  return { kind, distances };
}
