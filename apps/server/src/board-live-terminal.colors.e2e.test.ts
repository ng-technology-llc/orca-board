// 验收测试：#328 第 2 条（同一屏带颜色的输出在画面里颜色对）。工人要提供的 data-testid 见 board-live-terminal.e2e.test.ts 开头。
// 做法：终端里清屏后画出一屏色块（背景色的空格），再截下 terminal-live-screen 这块的图，逐个色块取色，跟终端里的颜色值对照：
//   256 色、真彩是确定的数值，按数值比（每个通道差不超过 4）；16 色的具体数值随配色（取值表）定，按色相归类比（红、绿、黄、蓝、品红、青），
//   亮色同类；反显把前景色变成底色，所以「反显 + 前景某色」的色块必须正好等于该色；默认色反显后要和底色明显不同；
//   粗体：同色同字，粗体那行的笔画像素比普通那行多至少 10%，且笔画的色相是写的那个真彩色。
// 取色不依赖画面是怎么画的（DOM、canvas、WebGL 都行）。
import { expect, it } from "vitest";
import {
  colorDistance, decodePng, dominantColor, hueSat, inkPixels, luminance, patchBands, patchRuns, type Image, type Rgb,
} from "./board-live-terminal-pixels-test-fixture.ts";
import { SHELL, liveScreen, openPlainTerminal, waitScreenShows, withLiveBoard } from "./board-live-terminal-test-fixture.ts";

const OPEN_SHELL = `查看终端 ${SHELL.name} 的画面`;

type Hue = "red" | "yellow" | "green" | "cyan" | "blue" | "magenta";
type Expect = { readonly hue: Hue } | { readonly rgb: Rgb } | { readonly sameAs: number } | { readonly contrastWithBackground: true };
interface Patch { readonly name: string; readonly sgr: string; readonly want: Expect }

const PATCHES: readonly Patch[] = [
  { name: "16 色背景 41 红", sgr: "41", want: { hue: "red" } },
  { name: "16 色背景 42 绿", sgr: "42", want: { hue: "green" } },
  { name: "16 色背景 43 黄", sgr: "43", want: { hue: "yellow" } },
  { name: "16 色背景 44 蓝", sgr: "44", want: { hue: "blue" } },
  { name: "16 色背景 45 品红", sgr: "45", want: { hue: "magenta" } },
  { name: "16 色背景 46 青", sgr: "46", want: { hue: "cyan" } },
  { name: "16 色亮背景 101 亮红", sgr: "101", want: { hue: "red" } },
  { name: "16 色亮背景 102 亮绿", sgr: "102", want: { hue: "green" } },
  { name: "16 色亮背景 103 亮黄", sgr: "103", want: { hue: "yellow" } },
  { name: "16 色亮背景 104 亮蓝", sgr: "104", want: { hue: "blue" } },
  { name: "16 色亮背景 105 亮品红", sgr: "105", want: { hue: "magenta" } },
  { name: "16 色亮背景 106 亮青", sgr: "106", want: { hue: "cyan" } },
  { name: "反显 + 16 色前景 31 红（应等于 41 红）", sgr: "7;31", want: { sameAs: 0 } },
  { name: "256 色背景 196", sgr: "48;5;196", want: { rgb: [255, 0, 0] } },
  { name: "256 色背景 21", sgr: "48;5;21", want: { rgb: [0, 0, 255] } },
  { name: "256 色背景 173", sgr: "48;5;173", want: { rgb: [215, 135, 95] } },
  { name: "256 色背景 244（灰阶）", sgr: "48;5;244", want: { rgb: [128, 128, 128] } },
  { name: "反显 + 256 色前景 46", sgr: "7;38;5;46", want: { rgb: [0, 255, 0] } },
  { name: "真彩背景 255,80,80", sgr: "48;2;255;80;80", want: { rgb: [255, 80, 80] } },
  { name: "真彩背景 90,170,255", sgr: "48;2;90;170;255", want: { rgb: [90, 170, 255] } },
  { name: "反显 + 真彩前景 0,200,0", sgr: "7;38;2;0;200;0", want: { rgb: [0, 200, 0] } },
  { name: "默认色反显", sgr: "7", want: { contrastWithBackground: true } },
];
const PER_ROW = 11;
const PATCH_CELLS = 6;
const GAP_CELLS = 2;
const MARKER_CELLS = 10;
const TEXT_COLUMN = 14;
const TEXT = "MWMWMWMWMWMWMWMW";
const TEXT_RGB: Rgb = [255, 140, 0];
const DONE = "vt328-colors-done";

const HUE_RANGES: Readonly<Record<Hue, readonly [number, number]>> = {
  red: [335, 385], yellow: [25, 75], green: [75, 165], cyan: [165, 200], blue: [200, 250], magenta: [250, 335],
};

function patchRow(patches: readonly Patch[]): string {
  return patches.map((p) => `\x1b[${p.sgr}m${" ".repeat(PATCH_CELLS)}\x1b[0m${" ".repeat(GAP_CELLS)}`).join("");
}

function colorScreen(): string {
  const marker = (rgb: string): string => `\x1b[48;2;${rgb}m${" ".repeat(MARKER_CELLS)}\x1b[0m${" ".repeat(TEXT_COLUMN - MARKER_CELLS)}`;
  const text = `\x1b[38;2;${TEXT_RGB.join(";")}m`;
  return [
    "\x1b[H\x1b[2J", patchRow(PATCHES.slice(0, PER_ROW)), "\r\n\r\n", patchRow(PATCHES.slice(PER_ROW)), "\r\n\r\n",
    marker("40;90;160"), `${text}${TEXT}\x1b[0m\r\n\r\n`,
    marker("160;90;40"), `${text}\x1b[1m${TEXT}\x1b[0m\r\n\r\n`, `${DONE}\r\n`,
  ].join("");
}

function inHue(c: Rgb, hue: Hue): boolean {
  const { hue: h, sat } = hueSat(c);
  const [lo, hi] = HUE_RANGES[hue];
  return sat > 0.25 && ((h >= lo && h < hi) || (h + 360 >= lo && h + 360 < hi));
}

function matches(want: Expect, got: Rgb, colors: readonly Rgb[], bg: Rgb): boolean {
  if ("hue" in want) return inHue(got, want.hue);
  if ("rgb" in want) return got.every((v, i) => Math.abs(v - (want.rgb[i] ?? 0)) <= 4);
  if ("sameAs" in want) return colorDistance(got, colors[want.sameAs] ?? [-99, -99, -99]) <= 6;
  return Math.abs(luminance(got) - luminance(bg)) >= 0.25;
}

function mismatch(patch: Patch, got: Rgb, colors: readonly Rgb[], bg: Rgb): string | null {
  return matches(patch.want, got, colors, bg) ? null : `${patch.name}：画面上是 rgb(${got.join(",")})，要的是 ${JSON.stringify(patch.want)}`;
}

function textInk(img: Image, bg: Rgb, band: { readonly top: number; readonly bottom: number }): Rgb[] {
  const marker = patchRuns(img, Math.floor((band.top + band.bottom) / 2), bg)[0];
  if (marker === undefined) return [];
  const cell = (marker.right - marker.left + 1) / MARKER_CELLS;
  const left = Math.round(marker.left + TEXT_COLUMN * cell);
  return inkPixels(img, { left, right: Math.round(left + TEXT.length * cell) - 1, top: band.top, bottom: band.bottom }, bg);
}

function meanColor(pixels: readonly Rgb[]): Rgb {
  const sum = pixels.reduce<[number, number, number]>((acc, p) => [acc[0] + p[0], acc[1] + p[1], acc[2] + p[2]], [0, 0, 0]);
  const n = Math.max(1, pixels.length);
  return [sum[0] / n, sum[1] / n, sum[2] / n];
}

it("第 2 条：同一屏的 16 色、亮色、256 色、真彩、反显、粗体在画面里颜色对（截图取色，跟终端里的颜色值对照）", async () => {
  await withLiveBoard("zh-CN", async (board) => {
    board.core.write(SHELL.address, "vt328-color-ready\r\n");
    await openPlainTerminal(board.page, OPEN_SHELL);
    await waitScreenShows(board.page, "vt328-color-ready", 5000);
    board.core.write(SHELL.address, colorScreen());
    await waitScreenShows(board.page, DONE, 3000);

    const img = decodePng(await liveScreen(board.page).screenshot());
    const bg = dominantColor(img);
    const bands = patchBands(img, bg, 40).slice(0, 4);
    expect(bands.length, `截图里找到的色块行数（底色 rgb(${bg.join(",")})）`).toBe(4);
    const colors = [bands[0], bands[1]].flatMap((band) => (band === undefined ? [] : patchRuns(img, Math.floor((band.top + band.bottom) / 2), bg)))
      .map((run) => run.color);
    expect(colors.length, "截图里找到的色块个数").toBe(PATCHES.length);
    const wrong = PATCHES.map((patch, i) => mismatch(patch, colors[i] ?? [-1, -1, -1], colors, bg)).filter((m) => m !== null);
    expect(wrong).toEqual([]);

    const normal = textInk(img, bg, bands[2] ?? { top: 0, bottom: -1 });
    const bold = textInk(img, bg, bands[3] ?? { top: 0, bottom: -1 });
    expect(normal.length, "普通那行的笔画像素数").toBeGreaterThan(30);
    expect(bold.length, `粗体那行的笔画像素数（普通那行 ${String(normal.length)}）`).toBeGreaterThanOrEqual(normal.length * 1.1);
    const wantHue = hueSat(TEXT_RGB).hue;
    for (const [label, ink] of [["普通", normal], ["粗体", bold]] as const) {
      const got = hueSat(meanColor(ink)).hue;
      expect(Math.min(Math.abs(got - wantHue), 360 - Math.abs(got - wantHue)), `${label}那行笔画的色相（要 ${String(Math.round(wantHue))}°）`).toBeLessThanOrEqual(25);
    }
  });
});
