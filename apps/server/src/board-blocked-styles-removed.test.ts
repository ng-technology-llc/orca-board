// #349 验收打回：第 4 条「没有留下只给已删界面用的样式」。
// 拦下页、顶栏「拦下」按钮、「有待放行」横条删掉以后，只给它们用的样式和取值也要一起删。
// 下面的类名是开工前（主干 a4e0078）这三处界面在 className 里用过、且写在看板 .css 里的；
// 仍有别的界面（看板非测试源码）在用的照常保留，没人用了的就不该还写在 .css 里。
// 取值表 shared/tokens.css 同理：开工前只有 front-gate/front-gate.css 引用的取值，没人再 var() 引用就不该还在。
// 放在后台这边：要读文件，看板目录不许引 Node 内置模块（vitest 下 .css 用 ?raw 也读成空串）。
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

const SRC_DIR = resolve(import.meta.dirname, "../../board/src");

const DELETED_UI_CLASSES: readonly string[] = [
  "blocked-approve-row", "blocked-card", "blocked-card-badges", "blocked-card-header", "blocked-card-meta",
  "blocked-card--non-approvable", "blocked-cards-list", "blocked-channel-badge", "blocked-confirm-actions",
  "blocked-confirm-findings", "blocked-confirm-intro", "blocked-confirm-panel", "blocked-confirm-scope",
  "blocked-confirm-title", "blocked-filter-group", "blocked-finding-category", "blocked-finding-category--danger",
  "blocked-finding-category--warning", "blocked-finding-location", "blocked-finding-non-approvable",
  "blocked-finding-row", "blocked-findings-heading", "blocked-findings-list", "blocked-findings-section",
  "blocked-header-controls", "blocked-list-scroll", "blocked-list-title-group", "blocked-list-view",
  "blocked-meta-actor", "blocked-meta-fingerprint", "blocked-meta-project", "blocked-meta-target",
  "blocked-non-approvable-badge", "blocked-non-approvable-notice", "blocked-status-badge", "blocked-status-note",
  "nav-blocked-button", "nav-blocked-button--pending", "nav-blocked-badge",
  "pending-blocked-bar", "pending-blocked-bar-text",
  "danger-outline-button", "danger-solid-button", "detail-back-button", "detail-header", "detail-header-left",
  "detail-header-right", "detail-notice", "detail-notice--error", "detail-notice--info", "detail-title",
  "question-empty-state", "secondary-button", "secondary-button--active", "state-card-body", "state-card-title",
  "summary-pill", "summary-pill--danger",
];

const FRONT_GATE_ONLY_TOKENS: readonly string[] = ["--color-danger-badge-bg"];

function listFiles(dir: string, accept: (name: string) => boolean): string[] {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full, accept));
    else if (accept(entry.name)) out.push(full);
  }
  return out.sort();
}

function isProductSource(name: string): boolean {
  return /\.(ts|tsx)$/u.test(name) && !/\.test\.(ts|tsx)$/u.test(name) && !name.includes("test-fixture");
}

function stripComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//gu, " ");
}

function escapeRe(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

const productSource = listFiles(SRC_DIR, isProductSource).map((f) => readFileSync(f, "utf8")).join("\n");
const cssFiles = listFiles(SRC_DIR, (name) => name.endsWith(".css")).map((f) => ({
  rel: f.slice(SRC_DIR.length + 1),
  css: stripComments(readFileSync(f, "utf8")),
}));

// 源码里整词出现，或以「前缀--${」这种拼出来的修饰类出现，都算还有人用。
function isUsedByProductSource(className: string): boolean {
  if (new RegExp(`(^|[^a-zA-Z0-9_-])${escapeRe(className)}([^a-zA-Z0-9_-]|$)`, "u").test(productSource)) return true;
  const dash = className.indexOf("--");
  return dash > 0 && productSource.includes(`${className.slice(0, dash + 2)}\${`);
}

it("#349 第 4 条：拦下页、顶栏「拦下」按钮、「有待放行」横条用过而现在没人用的类，看板 .css 里不再有它们的样式", () => {
  const leftovers: string[] = [];
  for (const className of DELETED_UI_CLASSES) {
    if (isUsedByProductSource(className)) continue;
    const selectorRe = new RegExp(`\\.${escapeRe(className)}(?![a-zA-Z0-9_-])`, "u");
    for (const { rel, css } of cssFiles) {
      if (selectorRe.test(css)) leftovers.push(`${rel}: .${className}`);
    }
  }
  expect(leftovers, "只给已删界面用的样式还留着").toEqual([]);
});

it("#349 第 4 条：取值表里开工前只给拦下页样式用的取值，没有别处 var() 引用了就不再定义", () => {
  const everything = [productSource, ...cssFiles.map((f) => f.css)].join("\n");
  const leftovers = FRONT_GATE_ONLY_TOKENS.filter((token) => {
    const defined = new RegExp(`${escapeRe(token)}\\s*:`, "u").test(everything);
    const used = new RegExp(`var\\(\\s*${escapeRe(token)}\\s*[,)]`, "u").test(everything);
    return defined && !used;
  });
  expect(leftovers, "只给已删拦下页样式用的取值还留在取值表里").toEqual([]);
});
