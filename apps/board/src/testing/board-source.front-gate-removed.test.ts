// #349 验收测试：第 3 条（看板源码里不再有拦下页和接前台的东西；词典里没有只给拦下页用、已没人用的键）。
// 只看文件在不在、搜得到搜不到：
// - apps/board/src/front-gate/ 不存在；
// - apps/board/src 下非测试代码（不算 *.test.ts(x)、*-test-fixture.ts 和 testing/ 目录）搜不到
//   frontGate、FrontGate、front-gate、front_gate（front_gate_changed 事件名除外）、pendingBlocked（含首字母大写的 PendingBlocked）、
//   BlockedList、以 blocked. 开头的界面文字键；
// - 拦下页用的那些键（取自开工前的 packages/i18n/*/blocked.ts）要么已从中英词典里删掉，要么还有别处的产品代码在用
//   （「有人用」照 check:i18n 的算法：apps/、packages/ 下 .ts/.tsx/.js/.jsx 产品源码里按字符串写出了这个键，
//   测试、词典本身和拦下页自己的目录不算）。
// 看板的 tsconfig 不带 Node 类型，node:fs 照 board-files-test-fixture.ts 的办法在运行时取。
import { enMessages, zhCnMessages } from "@orca-board/i18n";
import { expect, it } from "vitest";

const BOARD_SRC = new URL("../", import.meta.url);
const REPO_ROOT = new URL("../../../../", import.meta.url);

type FsCall = (name: string, args: readonly unknown[]) => unknown;

function loadNodeFs(): FsCall {
  const proc: unknown = Reflect.get(globalThis, "process");
  if (typeof proc !== "object" || proc === null) throw new Error("这组测试要在 Node 下跑");
  const getBuiltinModule: unknown = Reflect.get(proc, "getBuiltinModule");
  if (typeof getBuiltinModule !== "function") throw new Error("缺 process.getBuiltinModule");
  const fs: unknown = Reflect.apply(getBuiltinModule, proc, ["node:fs"]);
  if (typeof fs !== "object" || fs === null) throw new Error("取不到 node:fs");
  return (name, args) => {
    const fn: unknown = Reflect.get(fs, name);
    if (typeof fn !== "function") throw new Error(`node:fs 里没有 ${name}`);
    const result: unknown = Reflect.apply(fn, fs, [...args]);
    return result;
  };
}

const callFs = loadNodeFs();

function pathExists(url: URL): boolean {
  return callFs("existsSync", [url]) === true;
}

function readText(url: URL): string {
  const text: unknown = callFs("readFileSync", [url, "utf8"]);
  if (typeof text !== "string") throw new Error(`读不了 ${url.href}`);
  return text;
}

interface DirEntry {
  readonly name: string;
  readonly isDirectory: boolean;
  readonly isFile: boolean;
}

function callEntryCheck(entry: object, method: string): boolean {
  const fn: unknown = Reflect.get(entry, method);
  return typeof fn === "function" && Reflect.apply(fn, entry, []) === true;
}

function listDir(dir: URL): DirEntry[] {
  const entries: unknown = callFs("readdirSync", [dir, { withFileTypes: true }]);
  if (!Array.isArray(entries)) throw new Error(`列不出 ${dir.href}`);
  return entries.map((entry: unknown) => {
    if (typeof entry !== "object" || entry === null) throw new Error(`${dir.href} 里有读不懂的条目`);
    const name: unknown = Reflect.get(entry, "name");
    if (typeof name !== "string") throw new Error(`${dir.href} 里有没名字的条目`);
    return { name, isDirectory: callEntryCheck(entry, "isDirectory"), isFile: callEntryCheck(entry, "isFile") };
  });
}

const SKIPPED_DIRS: ReadonlySet<string> = new Set(["node_modules", "dist", "coverage"]);

// 列出 dir 下所有文件，返回相对 root 的路径（用 / 分隔）。
function walkFiles(root: URL, relativeDir = ""): string[] {
  const files: string[] = [];
  for (const entry of listDir(new URL(relativeDir, root))) {
    if (entry.name.startsWith(".") || SKIPPED_DIRS.has(entry.name)) continue;
    const relativePath = `${relativeDir}${entry.name}`;
    if (entry.isDirectory) files.push(...walkFiles(root, `${relativePath}/`));
    else if (entry.isFile) files.push(relativePath);
  }
  return files;
}

function isBoardTestCode(relativePath: string): boolean {
  return (
    relativePath.startsWith("testing/") ||
    /\.test\.tsx?$/u.test(relativePath) ||
    /-test-fixture\.tsx?$/u.test(relativePath)
  );
}

const FORBIDDEN_SOURCE_PATTERNS: ReadonlyArray<{ readonly label: string; readonly pattern: RegExp }> = [
  { label: "frontGate", pattern: /frontGate/u },
  { label: "FrontGate", pattern: /FrontGate/u },
  { label: "front-gate", pattern: /front-gate/u },
  { label: "front_gate（front_gate_changed 除外）", pattern: /front_gate(?!_changed)/u },
  { label: "pendingBlocked / PendingBlocked", pattern: /[pP]endingBlocked/u },
  { label: "BlockedList", pattern: /BlockedList/u },
  { label: "以 blocked. 开头的界面文字键", pattern: /["'`]blocked\./u },
];

function findForbiddenSourceHits(relativePath: string, text: string): string[] {
  const hits: string[] = [];
  text.split("\n").forEach((line, index) => {
    for (const { label, pattern } of FORBIDDEN_SOURCE_PATTERNS) {
      if (pattern.test(line)) hits.push(`${relativePath}:${String(index + 1)} 搜到 ${label}：${line.trim()}`);
    }
  });
  return hits;
}

// 开工前 packages/i18n/zh-CN/blocked.ts、en/blocked.ts 里的全部键（只有拦下页、顶栏「拦下」按钮、「有待放行」横条
// 和看板把前台错误码翻成话时用；board.ts 里没有拦下相关的键）。
const BLOCKED_PAGE_KEYS: readonly string[] = [
  "blocked.nav_button",
  "blocked.nav_count",
  "blocked.nav_button_aria",
  "blocked.banner_pending_summary",
  "blocked.go_view_button",
  "blocked.view_title",
  "blocked.pending_badge",
  "blocked.filter_pending",
  "blocked.filter_all",
  "blocked.refresh_button",
  "blocked.refreshing_button",
  "blocked.loading",
  "blocked.empty_title",
  "blocked.empty_body",
  "blocked.privacy_notice",
  "blocked.status_pending",
  "blocked.status_approved",
  "blocked.status_consumed",
  "blocked.channel_git_push",
  "blocked.channel_github_write",
  "blocked.channel_research_write",
  "blocked.non_approvable_badge",
  "blocked.actor_label",
  "blocked.project_label",
  "blocked.project_unassigned",
  "blocked.target_label",
  "blocked.fingerprint_label",
  "blocked.findings_heading",
  "blocked.finding_location",
  "blocked.finding_cannot_approve_tag",
  "blocked.category_secret",
  "blocked.category_private_word",
  "blocked.category_owner_quote",
  "blocked.category_home_path_or_hostname",
  "blocked.category_email",
  "blocked.category_protected_workflow_or_check_config",
  "blocked.category_git_disallowed_ref",
  "blocked.category_git_protected_branch",
  "blocked.category_git_invalid_author",
  "blocked.category_git_disallowed_submodule",
  "blocked.category_git_disallowed_lfs",
  "blocked.category_git_large_binary",
  "blocked.category_git_invalid_bundle",
  "blocked.secret_cannot_approve_notice",
  "blocked.policy_cannot_approve_notice",
  "blocked.approve_button",
  "blocked.approve_confirm_title",
  "blocked.approve_confirm_scope",
  "blocked.approve_confirm_findings_intro",
  "blocked.approve_confirm_button",
  "blocked.approve_cancel_button",
  "blocked.approving_button",
  "blocked.approved_waiting_retry_note",
  "blocked.consumed_note",
  "blocked.feedback_approved",
  "blocked.feedback_already_approved",
  "blocked.feedback_fingerprint_mismatch",
  "blocked.feedback_not_found",
  "blocked.feedback_approval_forbidden",
  "blocked.feedback_board_device_required",
  "blocked.feedback_dismiss",
];

// 照 check:i18n 对「产品源码」的划法：apps/、packages/ 下的 .ts/.tsx/.js/.jsx，不算 .d.ts、*.test.*、packages/i18n/。
// 拦下页自己（apps/board/src/front-gate/）用着不算「别处在用」；删完以后这个目录本就不在了。
function isProductSourceForKeyScan(repoPath: string): boolean {
  if (repoPath.startsWith("packages/i18n/") || repoPath.startsWith("apps/board/src/front-gate/")) return false;
  if (!/^(?:apps|packages)\/.+\.(?:ts|tsx|js|jsx)$/u.test(repoPath)) return false;
  return !(repoPath.endsWith(".d.ts") || /\.test\.(?:ts|tsx|js|jsx)$/u.test(repoPath));
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

it("criterion 3: apps/board/src/front-gate/ 不存在", () => {
  expect(pathExists(new URL("front-gate/", BOARD_SRC)), "apps/board/src/front-gate/ 还在").toBe(false);
});

it("criterion 3: apps/board/src 下非测试代码搜不到 frontGate、FrontGate、front-gate、front_gate（front_gate_changed 除外）、pendingBlocked、BlockedList、blocked. 开头的界面文字键", () => {
  const sourceFiles = walkFiles(BOARD_SRC).filter((relativePath) => !isBoardTestCode(relativePath));
  expect(sourceFiles, "apps/board/src 下没找到非测试代码，测试没测到东西").toContain("BoardApp.tsx");
  const hits = sourceFiles.flatMap((relativePath) =>
    findForbiddenSourceHits(`apps/board/src/${relativePath}`, readText(new URL(relativePath, BOARD_SRC))));
  expect(hits).toEqual([]);
});

it("criterion 3: 拦下页用的词典键（开工前 blocked.ts 里的全部键）要么已从中英词典删掉，要么还有别处的产品代码在用", () => {
  const remainingKeys = BLOCKED_PAGE_KEYS.filter(
    (key) => Object.hasOwn(zhCnMessages, key) || Object.hasOwn(enMessages, key),
  );
  if (remainingKeys.length === 0) return;
  const productTexts = ["apps/", "packages/"].flatMap((top) =>
    walkFiles(new URL(top, REPO_ROOT))
      .map((relativePath) => `${top}${relativePath}`)
      .filter(isProductSourceForKeyScan)
      .map((repoPath) => readText(new URL(repoPath, REPO_ROOT))));
  expect(productTexts.length, "没扫到产品源码，测试没测到东西").toBeGreaterThan(0);
  const unusedKeys = remainingKeys.filter((key) => {
    const quoted = new RegExp(`["'\`]${escapeRegExp(key)}["'\`]`, "u");
    return !productTexts.some((text) => quoted.test(text));
  });
  expect(unusedKeys, "这些拦下页的键还在词典里，却已没有产品代码在用").toEqual([]);
});
