// #533（#426 第 3 张小单）验收：issues.list 按进度分五组。后台在本进程跑，看板是假 herdr-core，GitHub 是 PATH 上的假 gh
// （见 issues-api-test-fixture.ts）。只看接口返回，不看内部怎么实现；字段名不写死，按值去认。
import { expect, it } from "vitest";
import { expectMatchesIssuesContract, hasTimestamp, issueIn, leaves, numbersByGroup, objectHolding, valuesAt } from "./issues-api-answer-test-fixture.ts";
import { closedIssue, issueUrl, openIssue, prUrl, type FakeGhData, type FakeIssue, type FakePr } from "./issues-api-gh-test-fixture.ts";
import { callIssues, withIssuesEnv, type GroupMember } from "./issues-api-test-fixture.ts";


// 每张单该进哪组（注释里写的是分组规则第几条）。
const ISSUES: readonly FakeIssue[] = [
  closedIssue(1, 2), // 规则 1：2 天前关的；它的组里还有 AI 在等你，也只进「最近 7 天关掉」
  closedIssue(2, 10), // 10 天前关的：不返回
  openIssue(3, { labels: ["needs-info"] }), // 规则 2（b）
  openIssue(4), // 规则 2（a）：组里有 AI 在等你，同时开了 PR → 等你定
  openIssue(5, { labels: ["bug", "area:server"], title: "Fix the widget spinner" }), // 规则 3：开了 PR、也有工作组 → 已开 PR
  openIssue(6), // 规则 4：工作组 wk-6（一个 AI + 一个终端）
  openIssue(7), // 规则 5：别的项目里有个 o-7 组在等你，不算
  openIssue(8), // 规则 5：只有已合并的 PR 写了关闭它
  openIssue(10), // 规则 4：组里只有一个终端
  openIssue(26), // 规则 5：x-426 不算 #26 的组
  openIssue(426), // 规则 4：x-426 组
];

const PRS: readonly FakePr[] = [
  { number: 101, state: "OPEN", isDraft: false, closes: [1] },
  { number: 104, state: "OPEN", isDraft: false, closes: [4] },
  { number: 105, state: "OPEN", isDraft: true, closes: [5] },
  { number: 108, state: "MERGED", isDraft: false, closes: [8] },
];

const MEMBERS: readonly GroupMember[] = [
  { address: "t1", kind: "claude", group: "c-1", waiting: true },
  { address: "t4", kind: "claude", group: "wk-4", waiting: true },
  { address: "t5", kind: "claude", group: "wk-5" },
  { address: "t6", kind: "claude", group: "wk-6" },
  { address: "t16", kind: "shell", group: "wk-6" },
  { address: "t7", kind: "claude", group: "o-7", waiting: true, where: "other_repo" },
  { address: "t10", kind: "shell", group: "sh-10" },
  { address: "t426", kind: "claude", group: "x-426" },
  { address: "t427", kind: "claude", group: "x-426", waiting: true, where: "other_repo", machine: "box2" },
];

const DATA: FakeGhData = { mode: "ok", issues: ISSUES, prs: PRS };

const sorted = (xs: readonly number[]): number[] => [...xs].sort((a, b) => a - b);

it("#533 第 1 条 issues.list 对 remote_repo 项目返回五组、顺序固定，答复符合接口约定，同一张单只出现在一组", async () => {
  await withIssuesEnv({ members: MEMBERS, data: DATA }, async ({ server, projectIds }) => {
    const reply = await callIssues(server, "list", { projectId: projectIds.repo });
    expect(reply.status, reply.text.slice(0, 400)).toBe(200);
    await expectMatchesIssuesContract("list", reply.json);
    const groups = numbersByGroup(reply.json);
    const all = Object.values(groups).flat();
    expect(new Set(all).size).toBe(all.length);
    expect(sorted(all)).toEqual([1, 3, 4, 5, 6, 7, 8, 10, 26, 426]);
  });
});

it("#533 第 1 条 每张单带号、标题、GitHub 链接、标签名、更新时间、关闭时间、PR（号、链接、草稿）、工作组（组名、AI 的 id 和状态）", async () => {
  await withIssuesEnv({ members: MEMBERS, data: DATA }, async ({ server, projectIds, idOf }) => {
    const reply = await callIssues(server, "list", { projectId: projectIds.repo });
    expect(reply.status, reply.text.slice(0, 400)).toBe(200);

    const five = issueIn(reply.json, 5);
    const fiveSrc = ISSUES.find((i) => i.number === 5);
    expect(five["number"]).toBe(5);
    expect(leaves(five)).toContain("Fix the widget spinner");
    expect(leaves(five)).toContain(issueUrl(5));
    expect(leaves(five)).toEqual(expect.arrayContaining(["bug", "area:server"]));
    expect(hasTimestamp(five, fiveSrc?.updatedAt ?? "")).toBe(true);

    const pr = objectHolding(five, prUrl(105));
    expect(pr, "PR of #5 (link)").not.toBeNull();
    expect(Object.values(pr ?? {})).toContain(105);
    expect(valuesAt(pr, /draft/iu)).toContain(true);
    const pr4 = objectHolding(issueIn(reply.json, 4), prUrl(104));
    expect(valuesAt(pr4, /draft/iu)).toContain(false);

    const crew = objectHolding(five, "wk-5");
    expect(crew, "work group of #5 (name)").not.toBeNull();
    const member = objectHolding(crew, idOf("t5"));
    expect(member, "AI t5 in the work group of #5").not.toBeNull();
    expect(Object.values(member ?? {})).toContain("idle");
    const waitingMember = objectHolding(objectHolding(issueIn(reply.json, 4), "wk-4"), idOf("t4"));
    expect(Object.values(waitingMember ?? {})).toContain("waiting");

    const one = issueIn(reply.json, 1);
    expect(hasTimestamp(one, ISSUES.find((i) => i.number === 1)?.closedAt ?? "")).toBe(true);
  });
});

it("#533 第 2 条 分组规则 1–5 和先后都对：既等你又开了 PR 进「等你定」、开了 PR 又有工作组进「已开 PR」、7 天前关的不出现", async () => {
  await withIssuesEnv({ members: MEMBERS, data: DATA }, async ({ server, projectIds }) => {
    const reply = await callIssues(server, "list", { projectId: projectIds.repo });
    expect(reply.status, reply.text.slice(0, 400)).toBe(200);
    const groups = numbersByGroup(reply.json);
    expect({
      waiting_on_owner: sorted(groups.waiting_on_owner),
      in_progress: sorted(groups.in_progress),
      pr_open: sorted(groups.pr_open),
      not_started: sorted(groups.not_started),
      recently_closed: sorted(groups.recently_closed),
    }).toEqual({
      waiting_on_owner: [3, 4],
      in_progress: [6, 10, 426],
      pr_open: [5],
      not_started: [7, 8, 26],
      recently_closed: [1],
    });
    expect(Object.values(groups).flat()).not.toContain(2);
  });
});

it("#533 第 3 条 组名 x-426 的 AI 挂在 #426 上、不挂在 #26 上；别的项目里同名的组不算", async () => {
  await withIssuesEnv({ members: MEMBERS, data: DATA }, async ({ server, projectIds, idOf }) => {
    const reply = await callIssues(server, "list", { projectId: projectIds.repo });
    expect(reply.status, reply.text.slice(0, 400)).toBe(200);
    const i426 = issueIn(reply.json, 426);
    const i26 = issueIn(reply.json, 26);
    expect(leaves(i426)).toContain("x-426");
    expect(leaves(i426)).toContain(idOf("t426"));
    expect(leaves(i426)).not.toContain(idOf("t427"));
    expect(leaves(i26)).not.toContain("x-426");
    expect(leaves(i26)).not.toContain(idOf("t426"));
    expect(leaves(issueIn(reply.json, 7))).not.toContain("o-7");
    expect(leaves(issueIn(reply.json, 7))).not.toContain(idOf("t7"));
  });
});

function bulk(count: number): FakeGhData {
  const issues: FakeIssue[] = [];
  const prs: FakePr[] = [];
  for (let n = 1; n <= count; n += 1) {
    issues.push(n % 5 === 0 ? closedIssue(n, 1) : openIssue(n));
    if (n % 2 === 0) prs.push({ number: 1_000 + n, state: "OPEN", isDraft: n % 4 === 0, closes: [n] });
  }
  return { mode: "ok", issues, prs };
}

async function ghCallsForOneList(count: number): Promise<number> {
  let calls = -1;
  await withIssuesEnv({ members: [], data: bulk(count) }, async ({ server, projectIds, gh }) => {
    const before = gh.calls().length;
    const reply = await callIssues(server, "list", { projectId: projectIds.repo });
    expect(reply.status, reply.text.slice(0, 400)).toBe(200);
    expect(Object.values(numbersByGroup(reply.json)).flat()).toHaveLength(count);
    calls = gh.calls().length - before;
  });
  return calls;
}

it("#533 第 8 条 一次 issues.list 调 gh 的次数不随工单数增长（3 张和 30 张一样多）", async () => {
  const few = await ghCallsForOneList(3);
  const many = await ghCallsForOneList(30);
  expect(few).toBeGreaterThan(0);
  expect(many).toBe(few);
});
