import { inflateSync } from "node:zlib";

// Reads colors straight from a browser screenshot, so the check does not depend on how the page draws the
// terminal (DOM, canvas or WebGL). The screen under test is laid out by the test as solid color patches
// (background-colored spaces) on otherwise empty rows; this file finds those patches and their colors.
export type Rgb = readonly [number, number, number];

export interface Image { readonly width: number; readonly height: number; pixel(x: number, y: number): Rgb }

const PNG_SIGNATURE_BYTES = 8;

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  return pb <= pc ? b : c;
}

function unfilter(raw: Buffer, width: number, height: number, bpp: number): Buffer {
  const stride = width * bpp;
  const out = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y += 1) {
    const filter = raw[y * (stride + 1)] ?? 0;
    for (let i = 0; i < stride; i += 1) {
      const x = raw[y * (stride + 1) + 1 + i] ?? 0;
      const a = i >= bpp ? (out[y * stride + i - bpp] ?? 0) : 0;
      const b = y > 0 ? (out[(y - 1) * stride + i] ?? 0) : 0;
      const c = i >= bpp && y > 0 ? (out[(y - 1) * stride + i - bpp] ?? 0) : 0;
      const predictor = [0, a, b, (a + b) >> 1, paeth(a, b, c)][filter] ?? 0;
      out[y * stride + i] = (x + predictor) & 0xff;
    }
  }
  return out;
}

/** Decodes the 8-bit RGB / RGBA, non-interlaced PNGs that Chromium screenshots produce. */
export function decodePng(png: Buffer): Image {
  let offset = PNG_SIGNATURE_BYTES;
  let width = 0;
  let height = 0;
  let bpp = 0;
  const idat: Buffer[] = [];
  while (offset < png.length) {
    const length = png.readUInt32BE(offset);
    const type = png.toString("ascii", offset + 4, offset + 8);
    const data = png.subarray(offset + 8, offset + 8 + length);
    if (type === "IHDR") {
      width = data.readUInt32BE(0);
      height = data.readUInt32BE(4);
      if (data[8] !== 8 || data[12] !== 0) throw new Error("screenshot PNG is not 8-bit non-interlaced");
      bpp = data[9] === 6 ? 4 : 3;
    } else if (type === "IDAT") idat.push(data);
    offset += 12 + length;
  }
  const pixels = unfilter(inflateSync(Buffer.concat(idat)), width, height, bpp);
  return {
    width, height,
    pixel: (x, y) => {
      const i = (y * width + x) * bpp;
      return [pixels[i] ?? 0, pixels[i + 1] ?? 0, pixels[i + 2] ?? 0];
    },
  };
}

export function colorDistance(a: Rgb, b: Rgb): number {
  return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
}

/** The most common color of the image: the terminal's default background when the screen is mostly empty. */
export function dominantColor(img: Image): Rgb {
  const counts = new Map<string, { color: Rgb; n: number }>();
  for (let y = 0; y < img.height; y += 2) {
    for (let x = 0; x < img.width; x += 2) {
      const color = img.pixel(x, y);
      const key = color.join(",");
      const entry = counts.get(key) ?? { color, n: 0 };
      entry.n += 1;
      counts.set(key, entry);
    }
  }
  return [...counts.values()].sort((p, q) => q.n - p.n)[0]?.color ?? [0, 0, 0];
}

export interface Band { readonly top: number; readonly bottom: number }

/**
 * Horizontal bands where at least `minInk` pixels per row differ from the background: the rows of the screen
 * that carry a patch. Bands shorter than 80% of the tallest one (text-only rows, the cursor) are dropped.
 */
export function patchBands(img: Image, bg: Rgb, minInk: number): Band[] {
  const bands: Band[] = [];
  let top = -1;
  for (let y = 0; y <= img.height; y += 1) {
    let ink = 0;
    for (let x = 0; y < img.height && x < img.width; x += 1) if (colorDistance(img.pixel(x, y), bg) > 24) ink += 1;
    if (ink >= minInk && top < 0) top = y;
    if (ink < minInk && top >= 0) {
      bands.push({ top, bottom: y - 1 });
      top = -1;
    }
  }
  const tallest = Math.max(0, ...bands.map((b) => b.bottom - b.top + 1));
  return bands.filter((b) => b.bottom - b.top + 1 >= tallest * 0.8);
}

export interface Run { readonly left: number; readonly right: number; readonly color: Rgb }

/** Solid single-color runs along row `y`, left to right; runs shorter than 60% of the longest are dropped. */
export function patchRuns(img: Image, y: number, bg: Rgb): Run[] {
  const runs: Run[] = [];
  let start = -1;
  let first: Rgb = bg;
  for (let x = 0; x <= img.width; x += 1) {
    const p = x < img.width ? img.pixel(x, y) : bg;
    const sameRun = start >= 0 && colorDistance(p, first) <= 8;
    if (start >= 0 && !sameRun) {
      runs.push({ left: start, right: x - 1, color: img.pixel(Math.floor((start + x - 1) / 2), y) });
      start = -1;
    }
    if (start < 0 && colorDistance(p, bg) > 8) {
      start = x;
      first = p;
    }
  }
  const longest = Math.max(0, ...runs.map((r) => r.right - r.left + 1));
  return runs.filter((r) => r.right - r.left + 1 >= longest * 0.6);
}

/** Pixels inside the box that differ clearly from the background (glyph ink), with their colors. */
export function inkPixels(img: Image, box: { readonly left: number; readonly right: number } & Band, bg: Rgb): Rgb[] {
  const ink: Rgb[] = [];
  for (let y = box.top; y <= box.bottom; y += 1) {
    for (let x = box.left; x <= box.right && x < img.width; x += 1) {
      const p = img.pixel(x, y);
      if (colorDistance(p, bg) > 60) ink.push(p);
    }
  }
  return ink;
}

/** HSL hue in degrees (0..360) and saturation (0..1). */
export function hueSat(c: Rgb): { readonly hue: number; readonly sat: number } {
  const r = c[0] / 255;
  const g = c[1] / 255;
  const b = c[2] / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d === 0) return { hue: 0, sat: 0 };
  const sat = d / (1 - Math.abs(max + min - 1));
  let sector = (r - g) / d + 4;
  if (max === r) sector = ((g - b) / d) % 6;
  else if (max === g) sector = (b - r) / d + 2;
  return { hue: (sector * 60 + 360) % 360, sat };
}

/** WCAG relative luminance (0..1). */
export function luminance(c: Rgb): number {
  const lin = c.map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (lin[0] ?? 0) + 0.7152 * (lin[1] ?? 0) + 0.0722 * (lin[2] ?? 0);
}
