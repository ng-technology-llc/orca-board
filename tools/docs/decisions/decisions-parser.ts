interface ParsedTag {
  readonly source: string;
  readonly relation: string;
  readonly supersedes: readonly number[];
  readonly body: string;
}

export interface ParsedEntry {
  readonly number: number;
  readonly rawNumber: string;
  readonly line: number;
  readonly raw: string;
  readonly annotationRaw: string | null;
  readonly annotationSegments: readonly string[];
  readonly contentWithoutAnnotation: string;
  readonly tag: ParsedTag | null;
  readonly tagError: string | null;
}

export interface ParsedDocument {
  readonly entries: readonly ParsedEntry[];
  readonly strayLines: readonly number[];
}

export const TAGGED_ENTRY_MIN_NUMBER = 66;

const ENTRY_LINE_RE = /^(\d+)\. (.*)$/u;
const ANNOTATION_WRAPPER_RE = /^（([^）]+)）(.*)$/u;
const ANNOTATION_LOOSE_SEG_RE = /已被第 ([1-9]\d*) 条改写/u;
const ANNOTATION_STRICT_SEG_RE = /^(?:「[^「」]*\S[^「」]*」)?已被第 ([1-9]\d*) 条改写$/u;
const TAGGED_HEAD_RE = /^(\d{4}-\d{2}-\d{2})［([^｜］]+)｜([^］]+)］：(.*)$/u;
const ISO_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/u;
const SUPERSEDES_RE = /^取代第 ([1-9]\d*(?:、[1-9]\d*)*) 条$/u;
const ALLOWED_SOURCES: ReadonlySet<string> = new Set(["交办人打字", "同意推荐"]);

function isValidIsoDate(date: string): boolean {
  const match = ISO_DATE_RE.exec(date);
  if (match === null) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === day
  );
}

export function parseAnnotationRef(segment: string, mode: "strict" | "loose"): number | null {
  const re = mode === "strict" ? ANNOTATION_STRICT_SEG_RE : ANNOTATION_LOOSE_SEG_RE;
  const match = re.exec(segment);
  return match === null ? null : Number(match[1]);
}

function parseAnnotation(rest: string): {
  readonly annotationRaw: string | null;
  readonly annotationSegments: readonly string[];
  readonly contentWithoutAnnotation: string;
} {
  const match = ANNOTATION_WRAPPER_RE.exec(rest);
  if (match === null) {
    return { annotationRaw: null, annotationSegments: [], contentWithoutAnnotation: rest };
  }
  const inner = match[1] ?? "";
  const after = match[2] ?? "";
  const segments = inner.split("；");
  if (!segments.every((seg) => ANNOTATION_LOOSE_SEG_RE.test(seg))) {
    return { annotationRaw: null, annotationSegments: [], contentWithoutAnnotation: rest };
  }
  return { annotationRaw: inner, annotationSegments: segments, contentWithoutAnnotation: after };
}

function parseSupersedes(relation: string): readonly number[] | null {
  if (relation === "不取代") return [];
  const rawList = SUPERSEDES_RE.exec(relation)?.[1];
  if (rawList === undefined) return null;
  const nums = rawList.split("、").map((part) => Number(part));
  return new Set(nums).size === nums.length ? nums : null;
}

function parseEntryTag(content: string): {
  readonly tag: ParsedTag | null;
  readonly error: string | null;
} {
  const match = TAGGED_HEAD_RE.exec(content);
  if (match === null) {
    return {
      tag: null,
      error:
        "缺少合法的日期与来源标签（须为「YYYY-MM-DD［来源｜取代关系］：正文」，括号、竖线、冒号均须全角）",
    };
  }
  const [, date = "", source = "", relation = "", body = ""] = match;
  if (!isValidIsoDate(date)) {
    return { tag: null, error: `日期「${date}」不是合法的 YYYY-MM-DD 日期` };
  }
  if (!ALLOWED_SOURCES.has(source)) {
    return { tag: null, error: `来源「${source}」不合法，只能是「交办人打字」或「同意推荐」` };
  }
  const supersedes = parseSupersedes(relation);
  if (supersedes === null) {
    return {
      tag: null,
      error: `取代关系「${relation}」不合法，只能是「不取代」或「取代第 M 条」/「取代第 M、K 条」（数字前后各一个半角空格，多条用顿号分隔且不重复）`,
    };
  }
  if (body.trim().length === 0) return { tag: null, error: "正文不能为空" };
  return { tag: { source, relation, supersedes, body }, error: null };
}

export function parseDecisionsDocument(text: string): ParsedDocument {
  const lines = text.replace(/\r\n/gu, "\n").split("\n");
  const firstEntryIdx = lines.findIndex((line) => ENTRY_LINE_RE.test(line));
  if (firstEntryIdx < 0) return { entries: [], strayLines: [] };

  const entries: ParsedEntry[] = [];
  const strayLines: number[] = [];
  for (let idx = firstEntryIdx; idx < lines.length; idx += 1) {
    const line = lines[idx] ?? "";
    if (line.trim().length === 0) continue;
    const match = ENTRY_LINE_RE.exec(line);
    if (match === null) {
      strayLines.push(idx + 1);
      continue;
    }
    const rawNumber = match[1] ?? "";
    const num = Number(rawNumber);
    const ann = parseAnnotation(match[2] ?? "");
    const parsedTag =
      num >= TAGGED_ENTRY_MIN_NUMBER
        ? parseEntryTag(ann.contentWithoutAnnotation)
        : { tag: null, error: null };
    entries.push({
      number: num,
      rawNumber,
      line: idx + 1,
      raw: line,
      annotationRaw: ann.annotationRaw,
      annotationSegments: ann.annotationSegments,
      contentWithoutAnnotation: ann.contentWithoutAnnotation,
      tag: parsedTag.tag,
      tagError: parsedTag.error,
    });
  }
  return { entries, strayLines };
}
