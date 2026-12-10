/**
 * Reads CSS color values and computes WCAG 2.2 relative luminance / contrast ratio.
 * Supported: transparent, hex, named colors, rgb(a), hsl(a), hwb, lab, lch, oklab, oklch,
 * color(srgb | srgb-linear …). Channels outside the sRGB gamut are clamped.
 */
export interface Rgba {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

const NAMED_COLOR_TABLE = [
  "aliceblue:f0f8ff antiquewhite:faebd7 aqua:00ffff aquamarine:7fffd4 azure:f0ffff beige:f5f5dc bisque:ffe4c4",
  "black:000000 blanchedalmond:ffebcd blue:0000ff blueviolet:8a2be2 brown:a52a2a burlywood:deb887 cadetblue:5f9ea0",
  "chartreuse:7fff00 chocolate:d2691e coral:ff7f50 cornflowerblue:6495ed cornsilk:fff8dc crimson:dc143c cyan:00ffff",
  "darkblue:00008b darkcyan:008b8b darkgoldenrod:b8860b darkgray:a9a9a9 darkgreen:006400 darkgrey:a9a9a9",
  "darkkhaki:bdb76b darkmagenta:8b008b darkolivegreen:556b2f darkorange:ff8c00 darkorchid:9932cc darkred:8b0000",
  "darksalmon:e9967a darkseagreen:8fbc8f darkslateblue:483d8b darkslategray:2f4f4f darkslategrey:2f4f4f",
  "darkturquoise:00ced1 darkviolet:9400d3 deeppink:ff1493 deepskyblue:00bfff dimgray:696969 dimgrey:696969",
  "dodgerblue:1e90ff firebrick:b22222 floralwhite:fffaf0 forestgreen:228b22 fuchsia:ff00ff gainsboro:dcdcdc",
  "ghostwhite:f8f8ff gold:ffd700 goldenrod:daa520 gray:808080 green:008000 greenyellow:adff2f grey:808080",
  "honeydew:f0fff0 hotpink:ff69b4 indianred:cd5c5c indigo:4b0082 ivory:fffff0 khaki:f0e68c lavender:e6e6fa",
  "lavenderblush:fff0f5 lawngreen:7cfc00 lemonchiffon:fffacd lightblue:add8e6 lightcoral:f08080 lightcyan:e0ffff",
  "lightgoldenrodyellow:fafad2 lightgray:d3d3d3 lightgreen:90ee90 lightgrey:d3d3d3 lightpink:ffb6c1",
  "lightsalmon:ffa07a lightseagreen:20b2aa lightskyblue:87cefa lightslategray:778899 lightslategrey:778899",
  "lightsteelblue:b0c4de lightyellow:ffffe0 lime:00ff00 limegreen:32cd32 linen:faf0e6 magenta:ff00ff maroon:800000",
  "mediumaquamarine:66cdaa mediumblue:0000cd mediumorchid:ba55d3 mediumpurple:9370db mediumseagreen:3cb371",
  "mediumslateblue:7b68ee mediumspringgreen:00fa9a mediumturquoise:48d1cc mediumvioletred:c71585",
  "midnightblue:191970 mintcream:f5fffa mistyrose:ffe4e1 moccasin:ffe4b5 navajowhite:ffdead navy:000080",
  "oldlace:fdf5e6 olive:808000 olivedrab:6b8e23 orange:ffa500 orangered:ff4500 orchid:da70d6 palegoldenrod:eee8aa",
  "palegreen:98fb98 paleturquoise:afeeee palevioletred:db7093 papayawhip:ffefd5 peachpuff:ffdab9 peru:cd853f",
  "pink:ffc0cb plum:dda0dd powderblue:b0e0e6 purple:800080 rebeccapurple:663399 red:ff0000 rosybrown:bc8f8f",
  "royalblue:4169e1 saddlebrown:8b4513 salmon:fa8072 sandybrown:f4a460 seagreen:2e8b57 seashell:fff5ee",
  "sienna:a0522d silver:c0c0c0 skyblue:87ceeb slateblue:6a5acd slategray:708090 slategrey:708090 snow:fffafa",
  "springgreen:00ff7f steelblue:4682b4 tan:d2b48c teal:008080 thistle:d8bfd8 tomato:ff6347 turquoise:40e0d0",
  "violet:ee82ee wheat:f5deb3 white:ffffff whitesmoke:f5f5f5 yellow:ffff00 yellowgreen:9acd32",
].join(" ");

const NAMED_COLOR_HEX: ReadonlyMap<string, string> = new Map(
  NAMED_COLOR_TABLE.split(" ").map((pair): [string, string] => {
    const [name = "", hex = ""] = pair.split(":");
    return [name, hex];
  }),
);

export const NAMED_COLOR_NAMES: ReadonlySet<string> = new Set(NAMED_COLOR_HEX.keys());

interface ColorArgs {
  readonly channels: readonly string[];
  readonly alpha: string | null;
}

type Triple = readonly [number, number, number];

function unsupported(raw: string): Error {
  return new Error(
    `unsupported color value "${raw}" (supported: hex, named, rgb(), hsl(), hwb(), lab(), lch(), oklab(), oklch(), color(srgb|srgb-linear …))`,
  );
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function readNumber(token: string, percentScale: number): number {
  if (token === "none") return 0;
  const parsed = token.endsWith("%")
    ? (Number.parseFloat(token) / 100) * percentScale
    : Number(token);
  if (!Number.isFinite(parsed)) throw new Error(`cannot read number "${token}"`);
  return parsed;
}

const HUE_UNITS: ReadonlyMap<string, number> = new Map([
  ["deg", 1],
  ["turn", 360],
  ["rad", 180 / Math.PI],
  ["grad", 0.9],
]);

function readHue(token: string): number {
  const match = /^(-?[\d.]+(?:e-?\d+)?)(deg|turn|rad|grad)?$/u.exec(token);
  if (token === "none") return 0;
  if (match === null) throw new Error(`cannot read hue "${token}"`);
  const value = Number(match[1]);
  const factor = HUE_UNITS.get(match[2] ?? "deg") ?? 1;
  return (((value * factor) % 360) + 360) % 360;
}

function channel(args: ColorArgs, index: number): string {
  const value = args.channels[index];
  if (value === undefined) throw new Error(`missing color channel ${String(index + 1)}`);
  return value;
}

function splitColorArgs(inner: string): ColorArgs {
  const [main = "", alpha] = inner.split("/");
  const parts = (main.includes(",") ? main.split(",") : main.trim().split(/\s+/u))
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (alpha !== undefined) return { channels: parts, alpha: alpha.trim() };
  if (parts.length === 4 && main.includes(",")) return { channels: parts.slice(0, 3), alpha: parts[3] ?? null };
  return { channels: parts, alpha: null };
}

function withAlpha(rgb: Triple, args: ColorArgs): Rgba {
  const alpha = args.alpha === null ? 1 : readNumber(args.alpha, 1);
  return { r: clamp01(rgb[0]), g: clamp01(rgb[1]), b: clamp01(rgb[2]), a: clamp01(alpha) };
}

function gammaEncode(linear: number): number {
  const sign = linear < 0 ? -1 : 1;
  const abs = Math.abs(linear);
  return sign * (abs <= 0.0031308 ? abs * 12.92 : 1.055 * abs ** (1 / 2.4) - 0.055);
}

function multiply(matrix: readonly Triple[], vector: Triple): Triple {
  const row = (i: number): number => {
    const m = matrix[i] ?? [0, 0, 0];
    return m[0] * vector[0] + m[1] * vector[1] + m[2] * vector[2];
  };
  return [row(0), row(1), row(2)];
}

function linearToSrgb(linear: Triple): Triple {
  return [gammaEncode(linear[0]), gammaEncode(linear[1]), gammaEncode(linear[2])];
}

function hslToRgb(hue: number, sat: number, light: number): Triple {
  const f = (n: number): number => {
    const k = (n + hue / 30) % 12;
    const a = sat * Math.min(light, 1 - light);
    return light - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
  };
  return [f(0), f(8), f(4)];
}

function hwbToRgb(hue: number, white: number, black: number): Triple {
  if (white + black >= 1) {
    const gray = white / (white + black);
    return [gray, gray, gray];
  }
  const base = hslToRgb(hue, 1, 0.5);
  const scale = 1 - white - black;
  return [base[0] * scale + white, base[1] * scale + white, base[2] * scale + white];
}

const OKLAB_TO_LMS: readonly Triple[] = [
  [1, 0.3963377774, 0.2158037573],
  [1, -0.1055613458, -0.0638541728],
  [1, -0.0894841775, -1.291485548],
];
const LMS_TO_LINEAR_SRGB: readonly Triple[] = [
  [4.0767416621, -3.3077115913, 0.2309699292],
  [-1.2684380046, 2.6097574011, -0.3413193965],
  [-0.0041960863, -0.7034186147, 1.707614701],
];
const XYZ_D50_TO_D65: readonly Triple[] = [
  [0.955473421488075, -0.02309845494876471, 0.06325924320057072],
  [-0.0283697093338637, 1.0099953980813041, 0.021041441191917323],
  [0.012314014864481998, -0.020507649298898964, 1.330365926242124],
];
const XYZ_D65_TO_LINEAR_SRGB: readonly Triple[] = [
  [3.2409699419045226, -1.537383177570094, -0.4986107602930034],
  [-0.9692436362808796, 1.8759675015077202, 0.04155505740717559],
  [0.05563007969699366, -0.20397695888897652, 1.0569715142428786],
];
const D50_WHITE: Triple = [0.3457 / 0.3585, 1, (1 - 0.3457 - 0.3585) / 0.3585];

function oklabToRgb(lab: Triple): Triple {
  const lms = multiply(OKLAB_TO_LMS, lab);
  return linearToSrgb(multiply(LMS_TO_LINEAR_SRGB, [lms[0] ** 3, lms[1] ** 3, lms[2] ** 3]));
}

function labToRgb(lab: Triple): Triple {
  const epsilon = 216 / 24389;
  const kappa = 24389 / 27;
  const fy = (lab[0] + 16) / 116;
  const fx = fy + lab[1] / 500;
  const fz = fy - lab[2] / 200;
  const inverse = (f: number): number => (f ** 3 > epsilon ? f ** 3 : (116 * f - 16) / kappa);
  const y = lab[0] > kappa * epsilon ? fy ** 3 : lab[0] / kappa;
  const xyzD50: Triple = [inverse(fx) * D50_WHITE[0], y, inverse(fz) * D50_WHITE[2]];
  return linearToSrgb(multiply(XYZ_D65_TO_LINEAR_SRGB, multiply(XYZ_D50_TO_D65, xyzD50)));
}

function polarToRect(lightness: number, chroma: number, hue: number): Triple {
  const rad = (hue * Math.PI) / 180;
  return [lightness, chroma * Math.cos(rad), chroma * Math.sin(rad)];
}

function parseColorFunction(args: ColorArgs): Triple {
  const space = channel(args, 0);
  const rest: ColorArgs = { channels: args.channels.slice(1), alpha: args.alpha };
  const rgb: Triple = [readNumber(channel(rest, 0), 1), readNumber(channel(rest, 1), 1), readNumber(channel(rest, 2), 1)];
  if (space === "srgb") return rgb;
  if (space === "srgb-linear") return linearToSrgb(rgb);
  throw new Error(`unsupported color() space "${space}"`);
}

const FUNCTION_PARSERS: ReadonlyMap<string, (args: ColorArgs) => Triple> = new Map([
  ["rgb", (a: ColorArgs): Triple => [readNumber(channel(a, 0), 255) / 255, readNumber(channel(a, 1), 255) / 255, readNumber(channel(a, 2), 255) / 255]],
  ["hsl", (a: ColorArgs): Triple => hslToRgb(readHue(channel(a, 0)), readNumber(channel(a, 1), 100) / 100, readNumber(channel(a, 2), 100) / 100)],
  ["hwb", (a: ColorArgs): Triple => hwbToRgb(readHue(channel(a, 0)), readNumber(channel(a, 1), 100) / 100, readNumber(channel(a, 2), 100) / 100)],
  ["oklab", (a: ColorArgs): Triple => oklabToRgb([readNumber(channel(a, 0), 1), readNumber(channel(a, 1), 0.4), readNumber(channel(a, 2), 0.4)])],
  ["oklch", (a: ColorArgs): Triple => oklabToRgb(polarToRect(readNumber(channel(a, 0), 1), readNumber(channel(a, 1), 0.4), readHue(channel(a, 2))))],
  ["lab", (a: ColorArgs): Triple => labToRgb([readNumber(channel(a, 0), 100), readNumber(channel(a, 1), 125), readNumber(channel(a, 2), 125)])],
  ["lch", (a: ColorArgs): Triple => labToRgb(polarToRect(readNumber(channel(a, 0), 100), readNumber(channel(a, 1), 150), readHue(channel(a, 2))))],
  ["color", parseColorFunction],
]);

function parseHex(raw: string, hex: string): Rgba {
  if (!/^(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/u.test(hex)) throw unsupported(raw);
  const full = hex.length <= 4 ? hex.replace(/[0-9a-f]/gu, (c) => c + c) : hex;
  const byte = (i: number): number => Number.parseInt(full.slice(i * 2, i * 2 + 2), 16) / 255;
  return { r: byte(0), g: byte(1), b: byte(2), a: full.length === 8 ? byte(3) : 1 };
}

export function parseCssColor(raw: string): Rgba {
  const value = raw.trim().toLowerCase();
  if (value === "transparent") return { r: 0, g: 0, b: 0, a: 0 };
  if (value.startsWith("#")) return parseHex(raw, value.slice(1));
  const named = NAMED_COLOR_HEX.get(value);
  if (named !== undefined) return parseHex(raw, named);
  const fn = /^([a-z-]+?)a?\((.*)\)$/su.exec(value);
  const parser = FUNCTION_PARSERS.get(fn?.[1] ?? "");
  if (fn === null || parser === undefined) throw unsupported(raw);
  const args = splitColorArgs(fn[2] ?? "");
  return withAlpha(parser(args), args);
}

/** Source-over compositing in gamma-encoded sRGB, as browsers paint. */
export function composite(top: Rgba, bottom: Rgba): Rgba {
  const a = top.a + bottom.a * (1 - top.a);
  if (a === 0) return { r: 0, g: 0, b: 0, a: 0 };
  const mix = (t: number, b: number): number => (t * top.a + b * bottom.a * (1 - top.a)) / a;
  return { r: mix(top.r, bottom.r), g: mix(top.g, bottom.g), b: mix(top.b, bottom.b), a };
}

/** WCAG 2.2 relative luminance (sRGB threshold 0.04045). */
export function relativeLuminance(color: Rgba): number {
  const lin = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * lin(color.r) + 0.7152 * lin(color.g) + 0.0722 * lin(color.b);
}

export function contrastRatio(first: Rgba, second: Rgba): number {
  const l1 = relativeLuminance(first);
  const l2 = relativeLuminance(second);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}
