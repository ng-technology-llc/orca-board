import { makeLineLookup } from "./css-declarations-test-fixture.ts";

/**
 * Pulls style-relevant text out of .ts/.tsx/.html sources: comments are dropped (so an
 * issue number like "#205" in a comment is never read as a color), string literals are
 * collected, and inline style entries are turned into (property, value) pairs.
 */
export interface SourceChunk {
  readonly text: string;
  readonly line: number;
}

interface StyleEntry {
  readonly property: string;
  readonly value: string;
  readonly line: number;
}

export interface ScriptScan {
  readonly strings: readonly SourceChunk[];
  readonly styleEntries: readonly StyleEntry[];
  readonly customPropertyLines: readonly number[];
}

export interface HtmlScan {
  readonly styleSheets: readonly SourceChunk[];
  readonly styleAttributes: readonly SourceChunk[];
  readonly attributeValues: readonly SourceChunk[];
}

const IDENT_CHAR_RE = /[\w$]/u;
const REGEX_PRECEDERS: ReadonlySet<string> = new Set([
  "", "(", ",", "=", ":", "[", "!", "&", "|", "?", "{", "}", ";", "+", "-", "*", "%", "<", ">", "~", "^",
]);
const REGEX_KEYWORDS: ReadonlySet<string> = new Set([
  "return", "typeof", "case", "do", "else", "in", "of", "new", "delete", "void", "throw", "yield", "await",
]);
const STYLE_KEY_RE =
  /^(?:color|background(?:-color|-image)?|border(?:-[a-z]+)*|outline(?:-color)?|box-shadow|text-shadow|fill|stroke|stop-color|flood-color|lighting-color|caret-color|accent-color|text-decoration(?:-color)?|column-rule(?:-color)?|scrollbar-color|font|font-size|(?:padding|margin)(?:-[a-z]+)*|gap|row-gap|column-gap)$/u;
const STRING_ENTRY_RE = /(?<![\w$-])["']?([A-Za-z][\w-]*)["']?\s*[:=]\s*\{?\s*(["'`])([^"'`\n]*)\2/gu;
const NUMBER_ENTRY_RE = /(?<![\w$-])["']?([A-Za-z][\w-]*)["']?\s*[:=]\s*\{?\s*(-?\d+(?:\.\d+)?)(?![\w.%])/gu;
const CUSTOM_PROPERTY_RE = /["'`]--[\w-]+["'`]\s*:|\.setProperty\(\s*["'`]--/gu;

function toKebab(key: string): string {
  return key.replace(/[A-Z]/gu, (c) => `-${c.toLowerCase()}`);
}

class ScriptScanner {
  readonly strings: SourceChunk[] = [];
  code = "";
  private readonly src: string;
  private readonly lineOf: (index: number) => number;
  private pos = 0;
  private lastSignificant = "";
  private lastWord = "";
  private spaced = false;

  constructor(src: string) {
    this.src = src;
    this.lineOf = makeLineLookup(src);
  }

  scanCode(stopAtBrace: boolean): void {
    let depth = 0;
    while (this.pos < this.src.length) {
      const ch = this.src.charAt(this.pos);
      if (stopAtBrace && ch === "}" && depth === 0) {
        this.emit(ch, ch);
        return;
      }
      if (ch === "{") depth += 1;
      if (ch === "}") depth -= 1;
      this.step(ch, this.src.charAt(this.pos + 1));
    }
  }

  private step(ch: string, next: string): void {
    if (ch === '"' || ch === "'") this.readQuoted(ch);
    else if (ch === "`") this.readTemplate();
    else if (ch === "/" && next === "/") this.skipComment("\n", 0);
    else if (ch === "/" && next === "*") this.skipComment("*/", 2);
    else if (ch === "/" && next !== ">" && this.lastSignificant !== "<" && this.regexAllowed()) this.readRegex();
    else this.emit(ch, ch);
  }

  private emit(text: string, significantAs: string): void {
    this.code += text;
    this.pos += text.length;
    if (/^\s+$/u.test(text)) {
      this.spaced = true;
      return;
    }
    const continuesWord = !this.spaced && IDENT_CHAR_RE.test(this.lastSignificant);
    const isWordChar = text.length === 1 && IDENT_CHAR_RE.test(significantAs);
    this.lastWord = isWordChar ? (continuesWord ? this.lastWord : "") + text : "";
    this.lastSignificant = significantAs;
    this.spaced = false;
  }

  private regexAllowed(): boolean {
    if (IDENT_CHAR_RE.test(this.lastSignificant)) return REGEX_KEYWORDS.has(this.lastWord);
    return REGEX_PRECEDERS.has(this.lastSignificant);
  }

  private readQuoted(quote: string): void {
    let i = this.pos + 1;
    while (i < this.src.length && this.src.charAt(i) !== quote && this.src.charAt(i) !== "\n") {
      i += this.src.charAt(i) === "\\" ? 2 : 1;
    }
    this.strings.push({ text: this.src.slice(this.pos + 1, i), line: this.lineOf(this.pos) });
    this.emit(this.src.slice(this.pos, Math.min(i + 1, this.src.length)), quote);
  }

  private readTemplate(): void {
    this.emit("`", "`");
    let chunkStart = this.pos;
    while (this.pos < this.src.length && this.src.charAt(this.pos) !== "`") {
      const ch = this.src.charAt(this.pos);
      if (ch === "$" && this.src.charAt(this.pos + 1) === "{") {
        this.strings.push({ text: this.src.slice(chunkStart, this.pos), line: this.lineOf(chunkStart) });
        this.emit("${", "{");
        this.scanCode(true);
        chunkStart = this.pos;
        continue;
      }
      this.code += this.src.slice(this.pos, this.pos + (ch === "\\" ? 2 : 1));
      this.pos += ch === "\\" ? 2 : 1;
    }
    this.strings.push({ text: this.src.slice(chunkStart, this.pos), line: this.lineOf(chunkStart) });
    this.emit(this.src.slice(this.pos, this.pos + 1), "`");
  }

  private skipComment(terminator: string, keep: number): void {
    const close = this.src.indexOf(terminator, this.pos + 2);
    const end = close === -1 ? this.src.length : close + keep;
    this.code += this.src.slice(this.pos, end).replace(/[^\n]/gu, " ");
    this.pos = end;
  }

  private readRegex(): void {
    let i = this.pos + 1;
    let inClass = false;
    while (i < this.src.length && this.src.charAt(i) !== "\n") {
      const ch = this.src.charAt(i);
      if (ch === "/" && !inClass) break;
      if (ch === "[") inClass = true;
      if (ch === "]") inClass = false;
      i += ch === "\\" ? 2 : 1;
    }
    i += 1;
    while (/[a-z]/u.test(this.src.charAt(i))) i += 1;
    this.emit(this.src.slice(this.pos, i), ")");
  }
}

function collectStyleEntries(code: string, lineOf: (index: number) => number): StyleEntry[] {
  const entries: StyleEntry[] = [];
  for (const match of code.matchAll(STRING_ENTRY_RE)) {
    const property = toKebab(match[1] ?? "");
    if (STYLE_KEY_RE.test(property)) entries.push({ property, value: match[3] ?? "", line: lineOf(match.index) });
  }
  for (const match of code.matchAll(NUMBER_ENTRY_RE)) {
    const property = toKebab(match[1] ?? "");
    if (STYLE_KEY_RE.test(property)) entries.push({ property, value: match[2] ?? "", line: lineOf(match.index) });
  }
  return entries;
}

export function scanScript(source: string): ScriptScan {
  const scanner = new ScriptScanner(source);
  scanner.scanCode(false);
  const lineOf = makeLineLookup(scanner.code);
  return {
    strings: scanner.strings,
    styleEntries: collectStyleEntries(scanner.code, lineOf),
    customPropertyLines: [...scanner.code.matchAll(CUSTOM_PROPERTY_RE)].map((m) => lineOf(m.index)),
  };
}

export function scanHtml(source: string): HtmlScan {
  const text = source.replace(/<!--[\s\S]*?-->/gu, (comment) => comment.replace(/[^\n]/gu, " "));
  const lineOf = makeLineLookup(text);
  const styleSheets = [...text.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/giu)].map((m) => ({
    text: m[1] ?? "",
    line: lineOf(m.index),
  }));
  const attributes = [...text.matchAll(/\s([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu)].map((m) => ({
    name: (m[1] ?? "").toLowerCase(),
    chunk: { text: m[2] ?? m[3] ?? "", line: lineOf(m.index) },
  }));
  return {
    styleSheets,
    styleAttributes: attributes.filter((a) => a.name === "style").map((a) => a.chunk),
    attributeValues: attributes.map((a) => a.chunk),
  };
}
