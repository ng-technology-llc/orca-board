// #554 验收测试共用（组件测试，宽屏 1280px）：`issues.list` 的假数据和假接口、打开左栏工单页、从外面读分组。
//
// 造的数据（看板快照用 sidebar-issues-test-fixture.tsx 的默认：甲、乙 remote_repo，丙 local，「其他」）：
//   甲 alpha-remote：等你定 2（#101、#102）、在做 1（#111）、已开 PR 0、没开始 3（#131–#133）、最近关掉 1（#141）；
//   乙 beta-remote：等你定 0、在做 2（#211、#212）、已开 PR 1（#221）、没开始 0、最近关掉 0。
// 标题里不含数字；工单号、条数里不含 7。
//
// 只从外面看：
//   - 工单页是「工单」标签（第二个）aria-controls 指向的 role=tabpanel 里的 sidebar-issues-page；
//   - 组标题：h1–h6 / role=heading / <summary>，或带 aria-label / aria-labelledby 的 section / ul / ol / group / list / region
//     （里面已经有标题的不重复算）；读的是读屏会念的字（aria-label、aria-labelledby，或去掉 aria-hidden 的文字），
//     里面要有条数（数字，或「没有」一类的词），不含项目名；
//   - 项目段：项目名所在的元素（筛选控件里的不算），段里的组标题在它后面、下一个项目名前面；
//   - 一行：标题所在的按钮 / 链接 / 列表项；工单归哪一组，看它前面最近的组标题。
import {
  API_PREFIX,
  ISSUE_GROUP_KEYS,
  ListIssuesOutputSchema,
  type GithubUnavailableReason,
  type IssueGroupKey,
  type ListIssuesOutput,
} from "@orca-board/contract";
import type { Locale } from "@orca-board/i18n";
import { waitFor } from "@testing-library/react";
import { expect } from "vitest";
import { isBefore } from "./sidebar-ci-test-fixture.tsx";
import {
  ALPHA,
  ALPHA_ID,
  BETA,
  openBoardWithConversation,
  openIssuesPage,
  textOf,
  type OpenBoard,
} from "./sidebar-issues-test-fixture.tsx";

export const PROJECT_NAMES = [ALPHA, BETA] as const;

// ---- 造数据 ----

export interface FakeIssue {
  readonly number: number;
  readonly title: string;
}

export type FakeGroups = Readonly<Record<IssueGroupKey, readonly FakeIssue[]>>;

export interface FakeIssuesProject {
  readonly groups: FakeGroups;
  readonly truncated: boolean;
}

export const ALPHA_GROUPS: FakeGroups = {
  waiting_on_owner: [{ number: 101, title: "alpha wait first" }, { number: 102, title: "alpha wait second" }],
  in_progress: [{ number: 111, title: "alpha doing first" }],
  pr_open: [],
  not_started: [{ number: 131, title: "alpha todo first" }, { number: 132, title: "alpha todo second" }, { number: 133, title: "alpha todo third" }],
  recently_closed: [{ number: 141, title: "alpha closed first" }],
};

export const BETA_GROUPS: FakeGroups = {
  waiting_on_owner: [],
  in_progress: [{ number: 211, title: "beta doing first" }, { number: 212, title: "beta doing second" }],
  pr_open: [{ number: 221, title: "beta review first" }],
  not_started: [],
  recently_closed: [],
};

/** 刷新后才出现的工单（甲，没开始）。 */
export const ALPHA_FRESH: FakeIssue = { number: 134, title: "alpha todo fresh" };

export function alphaAfterRefresh(): FakeIssuesProject {
  return { groups: { ...ALPHA_GROUPS, not_started: [...ALPHA_GROUPS.not_started, ALPHA_FRESH] }, truncated: false };
}

export function issuesOf(groups: FakeGroups): readonly FakeIssue[] {
  return ISSUE_GROUP_KEYS.flatMap((key) => groups[key]);
}

/** 页上会出现的造数据（项目名、工单标题），读固定文字时去掉。 */
export const DATA_TEXTS: readonly string[] = [...PROJECT_NAMES, ...issuesOf(ALPHA_GROUPS), ...issuesOf(BETA_GROUPS), ALPHA_FRESH]
  .map((item) => (typeof item === "string" ? item : item.title))
  .sort((a, b) => b.length - a.length);

function toOutput(projectId: string, project: FakeIssuesProject): ListIssuesOutput {
  const at = "2026-12-07T09:00:00.000Z";
  return ListIssuesOutputSchema.parse({
    projectId,
    truncated: project.truncated,
    groups: ISSUE_GROUP_KEYS.map((key) => ({
      key,
      issues: project.groups[key].map((issue) => ({
        number: issue.number, title: issue.title,
        url: `https://github.com/example-org/example-repo/issues/${String(issue.number)}`,
        labels: [], updatedAt: at, closedAt: key === "recently_closed" ? at : null, pullRequests: [], workGroups: [],
      })),
    })),
  });
}

// ---- 假的 issues.list ----

/** 一次请求回什么：数据，或 GITHUB_UNAVAILABLE 的原因。 */
export type FakeIssuesReply = FakeIssuesProject | { readonly error: GithubUnavailableReason };

export class FakeIssuesApi {
  /** 每次请求带的 projectId，按顺序。 */
  readonly calls: string[] = [];
  /** 某个项目第 n 次（从 1 起）请求回什么；默认甲、乙回上面的数据。 */
  reply: (projectId: string, call: number) => FakeIssuesReply | Promise<FakeIssuesReply> = (projectId) =>
    projectId === ALPHA_ID ? { groups: ALPHA_GROUPS, truncated: false } : { groups: BETA_GROUPS, truncated: false };

  callsFor(projectId: string): number {
    return this.calls.filter((id) => id === projectId).length;
  }

  async handle(projectId: string): Promise<Response> {
    this.calls.push(projectId);
    const got = await this.reply(projectId, this.callsFor(projectId));
    if ("error" in got) {
      const body = {
        defined: true, status: 502, code: "GITHUB_UNAVAILABLE", message: "GITHUB_UNAVAILABLE",
        data: { params: { reason: got.error }, retryable: got.error === "timeout", aiHint: got.error === "timeout" ? "retry_with_backoff" : "request_owner_action" },
      };
      return new Response(JSON.stringify(body), { status: 502, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify(toOutput(projectId, got)), { status: 200, headers: { "content-type": "application/json" } });
  }
}

const ISSUES_PATH = new RegExp(`^${API_PREFIX}/projects/([^/]+)/issues/?$`, "u");

export interface OpenIssues extends OpenBoard {
  readonly api: FakeIssuesApi;
  readonly page: HTMLElement;
}

/** 宽屏打开看板（`issues.list` 由 api 回），点开一个 AI 的对话，再点「工单」标签，返回工单页。 */
export async function openIssues(locale: Locale, api: FakeIssuesApi): Promise<OpenIssues> {
  const wrapFetch = (base: typeof globalThis.fetch): typeof globalThis.fetch => (input, init) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const match = ISSUES_PATH.exec(decodeURIComponent(new URL(req.url).pathname));
    if (req.method === "GET" && match?.[1] !== undefined) return api.handle(match[1]);
    return base(req);
  };
  const board = await openBoardWithConversation(locale, { wrapFetch });
  const page = await openIssuesPage(board.user, board.sidebar);
  return { ...board, api, page };
}

// ---- 读页面 ----

const FILTER_CONTROL = 'select, [role="listbox"], [role="radiogroup"], [role="combobox"], [role="option"], [data-testid="sidebar-project-filter"]';

function inFilter(el: Element): boolean {
  return el.closest(FILTER_CONTROL) !== null;
}

function labelledByText(el: Element): string | null {
  const ids = el.getAttribute("aria-labelledby");
  if (ids === null || ids.trim() === "") return null;
  return ids.split(/\s+/u).map((id) => {
    const target = document.getElementById(id);
    return target === null ? "" : spokenText(target, false);
  }).join(" ");
}

/** 读屏会念的字：aria-label、aria-labelledby，否则是去掉 aria-hidden / hidden 的文字（里面带 aria-label 的元素念它的 label）。 */
function spokenText(el: Element, useOwnLabel = true): string {
  if (useOwnLabel) {
    const aria = el.getAttribute("aria-label");
    if (aria !== null && aria.trim() !== "") return aria.trim();
    const byIds = labelledByText(el);
    if (byIds !== null && byIds.trim() !== "") return byIds.replace(/\s+/gu, " ").trim();
  }
  const parts: string[] = [];
  for (const child of Array.from(el.childNodes)) {
    if (child instanceof Text) { parts.push(child.data); continue; }
    if (!(child instanceof Element)) continue;
    if (child.getAttribute("aria-hidden") === "true" || child.hasAttribute("hidden")) continue;
    parts.push(spokenText(child, true));
  }
  return parts.join(" ").replace(/\s+/gu, " ").trim();
}

const HEADINGS = 'h1, h2, h3, h4, h5, h6, [role="heading"], summary';
const LABELLED_GROUPS = 'section, ul, ol, [role="group"], [role="list"], [role="region"]';
const COUNTISH = /\d|\bnone\b|\bno\b|没有|无/iu;

export interface GroupHeader {
  readonly el: HTMLElement;
  readonly spoken: string;
}

/** 页上所有的组标题（按文档顺序）。 */
function groupHeaders(page: HTMLElement): GroupHeader[] {
  const isGroupLabel = (spoken: string): boolean => spoken !== "" && COUNTISH.test(spoken) && !PROJECT_NAMES.some((n) => spoken.includes(n));
  const headings = Array.from(page.querySelectorAll<HTMLElement>(HEADINGS))
    .filter((el) => !inFilter(el))
    .map((el) => ({ el, spoken: spokenText(el) }))
    .filter((h) => isGroupLabel(h.spoken));
  const labelled = Array.from(page.querySelectorAll<HTMLElement>(LABELLED_GROUPS))
    .filter((el) => !inFilter(el) && (el.hasAttribute("aria-label") || el.hasAttribute("aria-labelledby")))
    .filter((el) => !headings.some((h) => el.contains(h.el)))
    .map((el) => ({ el, spoken: spokenText(el) }))
    .filter((h) => isGroupLabel(h.spoken));
  return [...headings, ...labelled].sort((a, b) => (isBefore(a.el, b.el) ? -1 : 1));
}

/** 项目名所在的元素（筛选控件里的不算）；没有返回 null。 */
export function projectMarker(page: HTMLElement, name: string): HTMLElement | null {
  const walker = document.createTreeWalker(page, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const parent = node.parentElement;
    if (parent !== null && !inFilter(parent) && (node.textContent ?? "").trim() === name) return parent;
  }
  const labelled = Array.from(page.querySelectorAll<HTMLElement>(`${LABELLED_GROUPS}, ${HEADINGS}`))
    .find((el) => !inFilter(el) && spokenText(el) === name);
  return labelled ?? null;
}

/** 标题文字所在的元素；没有返回 null。 */
export function titleElement(page: HTMLElement, title: string): HTMLElement | null {
  const walker = document.createTreeWalker(page, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if ((node.textContent ?? "").includes(title)) return node.parentElement;
  }
  return null;
}

export async function waitForIssue(page: HTMLElement, title: string): Promise<HTMLElement> {
  return waitFor(() => {
    const found = titleElement(page, title);
    if (found === null) throw new Error(`issue "${title}" is not on the issues page; page text: ${textOf(page).slice(0, 400)}`);
    return found;
  });
}

/** 一行：标题所在的按钮 / 链接 / 列表项 / 表格行。 */
export function rowOf(titleEl: HTMLElement): HTMLElement {
  return titleEl.closest<HTMLElement>('button, a[href], [role="button"], [role="link"], li, [role="listitem"], tr, [role="row"]') ?? titleEl;
}

/** 能点的元素：标题所在的 <button>、<a href>、role=button / role=link。 */
export function clickableOf(titleEl: HTMLElement): HTMLElement | null {
  return titleEl.closest<HTMLElement>('button, a[href], [role="button"], [role="link"]');
}

export function hasNumber(text: string, n: number): boolean {
  return new RegExp(`(^|\\D)${String(n)}(\\D|$)`, "u").test(text);
}

/** 条数为 0 的组标题：显示 0，或「没有」一类的词。 */
export function saysZero(spoken: string): boolean {
  return hasNumber(spoken, 0) || /\bnone\b|\bno\b|没有|无/iu.test(spoken);
}

/** el 前面最近的那一个（文档顺序，包着 el 的也算在前面）。 */
export function lastBefore<T extends { readonly el: HTMLElement }>(items: readonly T[], el: HTMLElement): T | undefined {
  return items.filter((item) => item.el !== el && isBefore(item.el, el)).at(-1);
}

/** 等某个项目的五组都出来（组标题数 = 5 × 项目数）。 */
export async function waitForGroups(page: HTMLElement, projects: number): Promise<GroupHeader[]> {
  return waitFor(() => {
    const headers = groupHeaders(page);
    expect(headers.map((h) => h.spoken), `${String(projects)} project(s) × 5 group headers on the issues page`).toHaveLength(5 * projects);
    return headers;
  });
}
