import {
  TAGGED_ENTRY_MIN_NUMBER,
  parseDecisionsDocument,
  type ParsedDocument,
  type ParsedEntry,
} from "./decisions-parser.ts";

export interface DecisionViolation {
  readonly entry: number | null;
  readonly line: number | null;
  readonly rule: 1 | 2 | 3 | 4 | 5;
  readonly message: string;
  readonly fix: string;
}

export interface CheckDecisionsInput {
  readonly base: string | null;
  readonly head: string;
}

interface Rule4Context {
  readonly baseByNum: ReadonlyMap<number, ParsedEntry>;
  readonly headByNum: ReadonlyMap<number, ParsedEntry>;
  readonly newSupersedesByNum: ReadonlyMap<number, ReadonlySet<number>>;
  readonly violations: DecisionViolation[];
}

const MAX_BODY_PERIODS = 2;
const MAX_BODY_CHARS = 250;
const ANNOTATION_STRICT_SEG_RE = /已被第 ([1-9]\d*) 条改写$/u;

function addViolation(
  violations: DecisionViolation[],
  entry: number | null,
  line: number | null,
  rule: DecisionViolation["rule"],
  message: string,
  fix: string,
): void {
  violations.push({ entry, line, rule, message, fix });
}

function previewLine(raw: string): string {
  const chars = Array.from(raw);
  return chars.length <= 48 ? raw : `${chars.slice(0, 48).join("")}…`;
}

function mapFirstByNumber(entries: readonly ParsedEntry[]): ReadonlyMap<number, ParsedEntry> {
  const map = new Map<number, ParsedEntry>();
  for (const entry of entries) {
    if (!map.has(entry.number)) map.set(entry.number, entry);
  }
  return map;
}

function checkNumbering(entries: readonly ParsedEntry[], violations: DecisionViolation[]): void {
  const seen = new Set<number>();
  let expected = 1;
  for (const entry of entries) {
    if (entry.rawNumber !== String(entry.number)) {
      addViolation(
        violations, entry.number, entry.line, 1,
        `编号「${entry.rawNumber}」带有多余前导零`,
        `把行首编号改为「${String(entry.number)}. 」`,
      );
    }
    if (seen.has(entry.number)) {
      addViolation(
        violations, entry.number, entry.line, 1,
        `编号重复（第 ${String(entry.number)} 条已出现过）`,
        `把本行编号改为从 1 起连续递增的唯一编号（下一可用编号为 ${String(expected)}）`,
      );
    } else if (entry.number !== expected) {
      addViolation(
        violations, entry.number, entry.line, 1,
        `编号不连续（期望第 ${String(expected)} 条，实际为第 ${String(entry.number)} 条）`,
        `补齐缺失编号或将本条编号调整为 ${String(expected)}，保持从 1 起连续递增且新条接在末尾`,
      );
      if (entry.number > expected) expected = entry.number + 1;
    } else {
      expected = entry.number + 1;
    }
    seen.add(entry.number);
  }
}

function checkRule1(headDoc: ParsedDocument, violations: DecisionViolation[]): void {
  for (const lineNum of headDoc.strayLines) {
    addViolation(
      violations, null, lineNum, 1,
      "条目区出现非条目行（不能夹杂说明文字，也不能把一条决定拆成多行）",
      `把第 ${String(lineNum)} 行并回对应条目末尾（一行一条），或把非条目说明移到第 1 条之前`,
    );
  }
  checkNumbering(headDoc.entries, violations);
  for (const entry of headDoc.entries) {
    if (entry.number >= TAGGED_ENTRY_MIN_NUMBER && entry.tagError !== null) {
      addViolation(
        violations, entry.number, entry.line, 1,
        entry.tagError,
        `按模板「${String(entry.number)}. YYYY-MM-DD［交办人打字｜不取代］：正文」补齐或修正标签（来源只允许「交办人打字」或「同意推荐」，取代关系只允许「不取代」或「取代第 M 条」/「取代第 M、K 条」）`,
      );
    }
  }
}

function checkRule2And3(headDoc: ParsedDocument, violations: DecisionViolation[]): void {
  for (const entry of headDoc.entries) {
    if (entry.number < TAGGED_ENTRY_MIN_NUMBER || entry.tag === null) continue;
    const chars = Array.from(entry.tag.body);
    const charCount = chars.length;
    const periodCount = chars.filter((ch) => ch === "。").length;
    if (periodCount > MAX_BODY_PERIODS || charCount > MAX_BODY_CHARS) {
      addViolation(
        violations, entry.number, entry.line, 2,
        `正文超出限制（当前 ${String(periodCount)} 个句号、${String(charCount)} 字，上限 ${String(MAX_BODY_PERIODS)} 个句号、${String(MAX_BODY_CHARS)} 字）`,
        `精简正文至不超过 ${String(MAX_BODY_PERIODS)} 个句号且不超过 ${String(MAX_BODY_CHARS)} 字（当前 ${String(periodCount)} 个句号、${String(charCount)} 字）`,
      );
    }
    if (entry.tag.source === "同意推荐" && entry.tag.supersedes.length > 0) {
      addViolation(
        violations, entry.number, entry.line, 3,
        `来源为「同意推荐」时只能是「不取代」（当前取代关系为「${entry.tag.relation}」）`,
        "若确由交办人打字明确推翻旧条，把来源改为「交办人打字」；否则把取代关系改为「不取代」并撤销对旧条的改写标注",
      );
    }
  }
}

function validateAddedSegment(
  baseEntry: ParsedEntry,
  headEntry: ParsedEntry,
  segment: string,
  ctx: Rule4Context,
): void {
  const preview = previewLine(baseEntry.raw);
  const match = ANNOTATION_STRICT_SEG_RE.exec(segment);
  if (match === null) {
    addViolation(
      ctx.violations, baseEntry.number, headEntry.line, 4,
      `新加的改写标注段「${segment}」不合规（新段必须以「已被第 K 条改写」结尾）`,
      `把新加的标注段改为「已被第 K 条改写」或「「…」已被第 K 条改写」，或恢复成基准上的原文（${preview}）`,
    );
    return;
  }
  const refNum = Number(match[1]);
  if (ctx.baseByNum.has(refNum)) {
    addViolation(
      ctx.violations, baseEntry.number, headEntry.line, 4,
      `新加标注引用的第 ${String(refNum)} 条在基准中已存在，不能借已有条目给旧条补加或追加标注`,
      `恢复成基准上的原文（${preview}）；只允许本次新增且标明取代第 ${String(baseEntry.number)} 条的条目追加标注`,
    );
    return;
  }
  if (!ctx.headByNum.has(refNum)) {
    addViolation(
      ctx.violations, baseEntry.number, headEntry.line, 4,
      `新加标注引用的第 ${String(refNum)} 条不存在`,
      `恢复成基准上的原文（${preview}），或先在文末新增第 ${String(refNum)} 条并写明取代第 ${String(baseEntry.number)} 条`,
    );
    return;
  }
  if (!(ctx.newSupersedesByNum.get(refNum)?.has(baseEntry.number) ?? false)) {
    addViolation(
      ctx.violations, baseEntry.number, headEntry.line, 4,
      `新加标注引用了第 ${String(refNum)} 条，但第 ${String(refNum)} 条的标签未写明取代第 ${String(baseEntry.number)} 条`,
      `在第 ${String(refNum)} 条的标签中写明「取代第 ${String(baseEntry.number)} 条」，或恢复成基准上的原文（${preview}）`,
    );
  }
}

function extractAddedSegments(
  baseEntry: ParsedEntry,
  headEntry: ParsedEntry,
  violations: DecisionViolation[],
): readonly string[] | null {
  const preview = previewLine(baseEntry.raw);
  if (headEntry.annotationRaw === null) {
    addViolation(
      violations, baseEntry.number, headEntry.line, 4,
      "原有改写标注被删除",
      `恢复成基准上的原文（${preview}），不得删改原有标注`,
    );
    return null;
  }
  if (baseEntry.annotationRaw === null) return headEntry.annotationSegments;
  if (headEntry.annotationRaw.startsWith(`${baseEntry.annotationRaw}；`)) {
    return headEntry.annotationRaw.slice(baseEntry.annotationRaw.length + 1).split("；");
  }
  addViolation(
    violations, baseEntry.number, headEntry.line, 4,
    "原有改写标注被改动或删减（原有的段必须一字不动，只允许在末尾用「；」追加新段）",
    `恢复成基准上的原文（${preview}）；如需追加新标注，请在原有括号末尾加上「；已被第 K 条改写」`,
  );
  return null;
}

function checkBaseEntryImmutability(baseEntry: ParsedEntry, ctx: Rule4Context): void {
  const preview = previewLine(baseEntry.raw);
  const headEntry = ctx.headByNum.get(baseEntry.number);
  if (headEntry === undefined) {
    addViolation(
      ctx.violations, baseEntry.number, null, 4,
      `基准中已有的第 ${String(baseEntry.number)} 条被删除`,
      `恢复成基准上的原文（${preview}）；若需推翻旧决定，请保留原条并在文末新增条目写明取代关系`,
    );
    return;
  }
  if (headEntry.raw === baseEntry.raw) return;
  if (
    headEntry.rawNumber !== baseEntry.rawNumber ||
    headEntry.contentWithoutAnnotation !== baseEntry.contentWithoutAnnotation
  ) {
    addViolation(
      ctx.violations, baseEntry.number, headEntry.line, 4,
      "已有条目内容被修改（旧条目除在开头追加合法改写标注外，正文一字不能改）",
      `恢复成基准上的原文（${preview}）；若被本次新条目取代，只能在编号后追加「（已被第 K 条改写）」标注`,
    );
    return;
  }
  const addedSegments = extractAddedSegments(baseEntry, headEntry, ctx.violations);
  if (addedSegments === null) return;
  for (const segment of addedSegments) {
    validateAddedSegment(baseEntry, headEntry, segment, ctx);
  }
}

function checkRule4(
  baseDoc: ParsedDocument,
  headDoc: ParsedDocument,
  violations: DecisionViolation[],
): void {
  const baseByNum = mapFirstByNumber(baseDoc.entries);
  const headByNum = mapFirstByNumber(headDoc.entries);
  const newSupersedesByNum = new Map<number, ReadonlySet<number>>();
  for (const entry of headDoc.entries) {
    if (!baseByNum.has(entry.number) && entry.tag !== null) {
      newSupersedesByNum.set(entry.number, new Set(entry.tag.supersedes));
    }
  }
  const ctx: Rule4Context = { baseByNum, headByNum, newSupersedesByNum, violations };
  for (const baseEntry of baseDoc.entries) {
    checkBaseEntryImmutability(baseEntry, ctx);
  }
}

function checkRule5(headDoc: ParsedDocument, violations: DecisionViolation[]): void {
  const headByNum = mapFirstByNumber(headDoc.entries);
  for (const entry of headDoc.entries) {
    if (entry.number < TAGGED_ENTRY_MIN_NUMBER || entry.tag === null) continue;
    for (const targetNum of entry.tag.supersedes) {
      const target = headByNum.get(targetNum);
      if (target === undefined) {
        addViolation(
          violations, entry.number, entry.line, 5,
          `标签写了取代第 ${String(targetNum)} 条，但清单中不存在第 ${String(targetNum)} 条`,
          "核对并修正取代的目标编号，或把取代关系改为「不取代」",
        );
        continue;
      }
      if (targetNum >= entry.number) {
        addViolation(
          violations, entry.number, entry.line, 5,
          `只能取代编号小于本条的旧条目（当前写了取代第 ${String(targetNum)} 条，不小于第 ${String(entry.number)} 条）`,
          `把取代目标改为小于 ${String(entry.number)} 的已有条目编号，或改为「不取代」`,
        );
        continue;
      }
      const requiredEnding = `已被第 ${String(entry.number)} 条改写`;
      if (!target.annotationSegments.some((seg) => seg.endsWith(requiredEnding))) {
        addViolation(
          violations, entry.number, entry.line, 5,
          `标签写了取代第 ${String(targetNum)} 条，但第 ${String(targetNum)} 条开头缺少以「${requiredEnding}」结尾的标注`,
          `在第 ${String(targetNum)} 条编号后加上「（${requiredEnding}）」（已有标注则在括号末尾追加「；${requiredEnding}」）`,
        );
      }
    }
  }
}

export function checkDecisions(input: CheckDecisionsInput): readonly DecisionViolation[] {
  const headDoc = parseDecisionsDocument(input.head);
  const violations: DecisionViolation[] = [];
  checkRule1(headDoc, violations);
  checkRule2And3(headDoc, violations);
  if (input.base !== null) checkRule4(parseDecisionsDocument(input.base), headDoc, violations);
  checkRule5(headDoc, violations);
  return violations;
}
