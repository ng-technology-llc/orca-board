// #322 验收：看板样式按功能区拆进各功能文件夹以后一直成立的几条——
// 第 1 条（入口 styles.css 只有 @import；shared/tokens.css、front-gate/front-gate.css 在；别的 .css 都在已有的功能文件夹
// 或 shared/ 里；index.html 只引 styles.css）、第 2 条（每份 .css 不超过 600 行）、第 4 条里「tokens.css 只有一块 :root」
// 和「front-gate.css 里只有拦下页的规则」（按 @media 和选择器判，不钉取值：后面的小单会把字面值换成取值表引用）。
// 第 3 条（接起来跟原文件逐条一样）、第 4 条「一字不差」、第 5 条（构建结果跟主干一样）判单时比，不留在仓库里。
// 放在后台这边：要读文件，看板目录不许引 Node 内置模块（vitest 下 .css 用 ?raw 也读成空串）；tools/ 是受保护路径。
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

const BOARD_DIR = resolve(import.meta.dirname, "../../board");
const SRC_DIR = join(BOARD_DIR, "src");
const ENTRY = "styles.css";
const TOKENS = "shared/tokens.css";
const FRONT_GATE = "front-gate/front-gate.css";
const MAX_CSS_LINES = 600;

// 主干上原 apps/board/src/styles.css 从「/* Front-gate blocked outbound queue */」起到末尾那一段的规则，按原来的先后：
// [所在 @media（顶层为空串）, 选择器]。
const FRONT_GATE_RULES: readonly (readonly [string, string])[] = [
  ["", ".nav-blocked-button"],
  ["", ".nav-blocked-button--pending"],
  ["", ".nav-blocked-badge"],
  ["", ".pending-blocked-bar"],
  ["", ".blocked-list-title-group, .blocked-header-controls, .blocked-filter-group"],
  ["", ".blocked-cards-list"],
  ["", ".blocked-card"],
  ["", ".blocked-card--non-approvable"],
  ["", ".blocked-card-header"],
  ["", ".blocked-card-badges, .blocked-card-meta"],
  ["", ".blocked-status-badge, .blocked-channel-badge, .blocked-non-approvable-badge"],
  ["", ".blocked-status-badge--pending"],
  ["", ".blocked-status-badge--approved"],
  ["", ".blocked-status-badge--consumed"],
  ["", ".blocked-channel-badge"],
  ["", ".blocked-non-approvable-badge"],
  ["", ".blocked-card-meta"],
  ["", ".blocked-meta-actor"],
  ["", ".blocked-meta-target, .blocked-meta-project, .blocked-meta-fingerprint"],
  ["", ".blocked-meta-fingerprint"],
  ["", ".blocked-findings-section"],
  ["", ".blocked-findings-heading"],
  ["", ".blocked-findings-list, .blocked-confirm-findings"],
  ["", ".blocked-finding-row"],
  ["", ".blocked-finding-category"],
  ["", ".blocked-finding-category--danger"],
  ["", ".blocked-finding-category--warning"],
  ["", ".blocked-finding-location"],
  ["", ".blocked-finding-non-approvable"],
  ["", ".blocked-non-approvable-notice"],
  ["", ".blocked-approve-row"],
  ["", ".blocked-confirm-panel"],
  ["", ".blocked-confirm-title"],
  ["", ".blocked-confirm-scope, .blocked-confirm-intro"],
  ["", ".blocked-confirm-intro"],
  ["", ".blocked-confirm-actions"],
  ["", ".blocked-status-note"],
  ["@media (max-width: 767px)", ".blocked-list-scroll"],
  ["@media (max-width: 767px)", ".blocked-card"],
  ["@media (max-width: 767px)", ".blocked-header-controls"],
  ["@media (max-width: 767px)", ".blocked-confirm-actions"],
];

interface CssBlock {
  readonly prelude: string;
  readonly body: string;
}

interface CssScan {
  readonly blocks: readonly CssBlock[];
  // 最后一块 } 之后剩下的文字（去掉空白）；块前面多出来的语句会落在下一块的 prelude 里。
  readonly trailing: string;
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//gu, "");
}

function squash(text: string): string {
  return text.replace(/\s+/gu, " ").trim();
}

function normalizeSelector(selector: string): string {
  return squash(selector).replace(/\s*,\s*/gu, ", ");
}

function normalizeMedia(prelude: string): string {
  return squash(prelude).replace(/\s*([():,])\s*/gu, "$1").replace(/^@media\(/u, "@media (");
}

// 字符串里的括号不算：先把引号里的内容换成等长空格，再在原文上按位置切。
function maskStrings(css: string): string {
  return css.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/gu, (match) => " ".repeat(match.length));
}

function scanTopLevelBlocks(css: string): CssScan {
  const masked = maskStrings(css);
  const blocks: CssBlock[] = [];
  let depth = 0;
  let segmentStart = 0;
  let bodyStart = 0;
  for (let index = 0; index < masked.length; index += 1) {
    const ch = masked.charAt(index);
    if (ch === "{") {
      if (depth === 0) bodyStart = index + 1;
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth !== 0) continue;
      blocks.push({ prelude: squash(css.slice(segmentStart, bodyStart - 1)), body: css.slice(bodyStart, index) });
      segmentStart = index + 1;
    }
  }
  return { blocks, trailing: squash(css.slice(segmentStart)) };
}

// 拍平成 [所在 @media, 选择器]；@media 里套的规则带上它的条件。
function flattenRules(css: string): (readonly [string, string])[] {
  const rules: (readonly [string, string])[] = [];
  const scan = scanTopLevelBlocks(css);
  for (const block of scan.blocks) {
    if (!block.prelude.startsWith("@media")) {
      rules.push(["", normalizeSelector(block.prelude)]);
      continue;
    }
    const media = normalizeMedia(block.prelude);
    const inner = scanTopLevelBlocks(block.body);
    for (const rule of inner.blocks) rules.push([media, normalizeSelector(rule.prelude)]);
    if (inner.trailing.length > 0) rules.push([media, `(块外) ${inner.trailing}`]);
  }
  if (scan.trailing.length > 0) rules.push(["(块外)", scan.trailing]);
  return rules;
}

// 相对 dir 的 .css 路径（用 / 分隔），按名字排。
function listCssFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, encoding: "utf8" })
    .map((rel) => rel.split("\\").join("/"))
    .filter((rel) => rel.endsWith(".css"))
    .sort();
}

// rel 相对 apps/board/src。
function readStyle(rel: string): string {
  const path = join(SRC_DIR, rel);
  expect(existsSync(path), `apps/board/src/${rel} 不存在`).toBe(true);
  return stripComments(readFileSync(path, "utf8"));
}

function countLines(text: string): number {
  if (text.length === 0) return 0;
  const breaks = text.split("\n").length - 1;
  return text.endsWith("\n") ? breaks : breaks + 1;
}

// 已有的功能文件夹：里面除了 .css 还有别的（代码或子文件夹）；只放样式的新文件夹不算。src 根和 testing/ 不算。
function isFeatureFolder(relDir: string): boolean {
  if (relDir === "" || /^testing(?:\/|$)/u.test(relDir)) return false;
  return readdirSync(join(SRC_DIR, relDir), { withFileTypes: true }).some(
    (entry) => entry.isDirectory() || !entry.name.endsWith(".css"),
  );
}

it("#322 1：apps/board/src/styles.css 里只有 @import，没有规则", () => {
  const css = readStyle(ENTRY);
  const importRe = /@import\s+(?:url\([^)]*\)|"[^"]*"|'[^']*')\s*;/gu;
  const imports = css.match(importRe) ?? [];
  expect(imports.length, "styles.css 里一条 @import 都没有").toBeGreaterThan(0);
  expect(squash(css.replace(importRe, "")), "styles.css 里除 @import 外还有别的").toBe("");
});

it("#322 1：apps/board/src/shared/tokens.css 和 apps/board/src/front-gate/front-gate.css 在", () => {
  expect(listCssFiles(SRC_DIR)).toEqual(expect.arrayContaining([TOKENS, FRONT_GATE]));
});

it("#322 1：别的样式文件都在 apps/board/src/ 下已有的功能文件夹或 shared/ 里", () => {
  const misplaced = listCssFiles(SRC_DIR).filter((rel) => {
    if (rel === ENTRY) return false;
    const slash = rel.lastIndexOf("/");
    return !isFeatureFolder(slash < 0 ? "" : rel.slice(0, slash));
  });
  expect(misplaced, "这些样式文件在 src 根上、testing/ 里或只放样式的新文件夹里").toEqual([]);
});

it("#322 1：apps/board/index.html 只引用 src/styles.css 一份样式", () => {
  const html = readFileSync(join(BOARD_DIR, "index.html"), "utf8");
  const cssRefs = [...html.matchAll(/[^\s"'()=<>]+\.css(?![\w-])/gu)].map((match) =>
    match[0].replace(/[?#].*$/u, "").replace(/^(?:\.?\/)+/u, ""),
  );
  expect(cssRefs).toEqual(["src/styles.css"]);
});

it("#322 2：apps/board/src/ 下每份 .css 不超过 600 行", () => {
  const files = listCssFiles(SRC_DIR);
  expect(files.length, "apps/board/src/ 下一份 .css 都没有").toBeGreaterThan(0);
  const tooLong = files
    .map((rel) => ({ file: rel, lines: countLines(readFileSync(join(SRC_DIR, rel), "utf8")) }))
    .filter((entry) => entry.lines > MAX_CSS_LINES);
  expect(tooLong).toEqual([]);
});

it("#322 4：shared/tokens.css 里只有一块 :root", () => {
  const scan = scanTopLevelBlocks(readStyle(TOKENS));
  expect(scan.blocks.map((block) => block.prelude)).toEqual([":root"]);
  expect(scan.trailing, ":root 块后面还有别的").toBe("");
  expect(scan.blocks[0]?.body.includes("{"), ":root 里不该再套规则").toBe(false);
});

it("#322 4：front-gate/front-gate.css 里只有拦下页的规则（按所在 @media 和选择器比，按原来的先后）", () => {
  const expected = FRONT_GATE_RULES.map(([media, selector]) => [
    media.length > 0 ? normalizeMedia(media) : "",
    normalizeSelector(selector),
  ]);
  expect(flattenRules(readStyle(FRONT_GATE))).toEqual(expected);
});
