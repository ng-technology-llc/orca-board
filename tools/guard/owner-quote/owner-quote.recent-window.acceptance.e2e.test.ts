// #371 验收预写（307-5）：第 2 条「只查最近 14 天」。
// 比对时只用最近 N 天（默认 14）内的消息，按消息自己的时间戳（Claude Code 的 timestamp、agy 的 created_at）；
// 天数用 --days 改；时间过了旧消息自动不再参与比对，同一份缓存不用重建。
// 只测外面看得到的：`node tools/guard/owner-quote/owner-quote.ts update|check` 的退出码和那一行 JSON。
// 夹具摆法、子进程环境、工人要提供的参数（--days、--now）见 owner-quote-role-test-fixture.ts。
//
// 时间戳都按「现在」往前推：同一份对话里混着 15 天前、13 天前、12 天零 1 小时前、1 天前的话（证明按每条消息的时间、不按整份文件）。
// 「往后拨 2 天」那条用 --now 注入，不靠真实时钟流逝。「12 天前」多推 1 小时，是为了拨 2 天以后明确落在 14 天以外，
// 不去碰「正好 14 天算里算外」这个小单没定的边界。
// 第 6 条（真实效果）负责人量，第 7 条（check 和 CI）判单时看，都不写成测试。
import { afterAll, beforeAll, expect, it } from "vitest";
import { OWNER, removeWorkspace } from "./owner-quote-test-fixture.ts";
import {
  DAY_MS,
  FOUND,
  NOT_FOUND,
  checkQuote,
  createRoleWorkspace,
  daysAgo,
  expectedSelfCheck,
  selfCheckProbes,
  updateOk,
  writeAgyConversation,
  writeClaudeConversation,
  type Conversation,
  type Probe,
  type RoleWorkspace,
} from "./owner-quote-role-test-fixture.ts";

const Q = {
  claude15: "月底对账的时候把每一笔退款和原始订单对上号，对不上的单独列一张表交给财务的同事去核实",
  claude13: "发票抬头填错的订单允许用户在七天之内自己改一次，超过七天就只能联系客服人工处理了",
  claude12: "仓库盘点那天前台照常接单，但是所有出库操作都先挂起，等盘点数字确认以后再统一放行出去",
  claude1: "会员积分的过期规则改成按每一笔积分自己的获得时间算，满一年过期，不再统一在年底清零",
  agy15: "客服回复模板里不要出现内部系统的名字，统一改成我们这边，免得用户看了以后一头雾水",
  agy13: "工单超过四十八小时没人回复要自动升级给组长，同时给用户发一条消息说明我们正在处理",
  agy12: "夜间值班的人收到告警以后先在群里回一个收到，十五分钟内处理不完再打电话叫第二个人",
  agy1: "每周一早上把上周所有严重级别的故障汇总成一页，写清原因、影响多久和后续要做的改进",
} as const;

let ws: RoleWorkspace | undefined;
let claude: Conversation | undefined;
let agy: Conversation | undefined;
/** 造夹具那一刻的真实时间；时间戳都相对它算。 */
let now = 0;

beforeAll(async () => {
  now = Date.now();
  ws = createRoleWorkspace();
  claude = writeClaudeConversation(ws, {
    sessionId: "2c4e6a80-1b3d-4f57-9e0a-8c2e4f6b1d39",
    cwd: "/tmp/shop-repo",
    turns: [
      { text: Q.claude15, at: daysAgo(now, 15) },
      { text: Q.claude13, at: daysAgo(now, 13) },
      { text: Q.claude12, at: daysAgo(now, 12, 1) },
      { text: Q.claude1, at: daysAgo(now, 1) },
    ],
  });
  agy = writeAgyConversation(ws, {
    sessionId: "7e9a1c3d-5f20-4b84-a6c8-0d2f4e6a8b17",
    turns: [
      { text: Q.agy15, at: daysAgo(now, 15) },
      { text: Q.agy13, at: daysAgo(now, 13) },
      { text: Q.agy12, at: daysAgo(now, 12, 1) },
      { text: Q.agy1, at: daysAgo(now, 1) },
    ],
  });
  await updateOk(ws);
});

afterAll(() => {
  removeWorkspace(ws);
});

function workspace(): RoleWorkspace {
  if (ws === undefined) throw new Error("夹具没建好");
  return ws;
}

function conv(c: Conversation | undefined): Conversation {
  if (c === undefined) throw new Error("夹具没建好");
  return c;
}

it("第 2 条：夹具自检——8 句都被 #318 的挑话规则挑成交办人的话，参考比对（不管时间）查得到、去掉所在对话后查不到", () => {
  const probes: Probe[] = [
    ...[Q.claude15, Q.claude13, Q.claude12, Q.claude1].map((quote) => ({ label: quote.slice(0, 8), quote, conv: conv(claude) })),
    ...[Q.agy15, Q.agy13, Q.agy12, Q.agy1].map((quote) => ({ label: quote.slice(0, 8), quote, conv: conv(agy) })),
  ];
  expect(selfCheckProbes(workspace(), [conv(claude), conv(agy)], probes)).toEqual(expectedSelfCheck(probes));
});

it("第 2 条：默认 14 天——时间戳是 15 天前的原话查不到（Claude Code、agy 各一句）", async () => {
  const w = workspace();
  expect([await checkQuote(w, Q.claude15), await checkQuote(w, Q.agy15)]).toEqual([NOT_FOUND, NOT_FOUND]);
});

it("第 2 条：默认 14 天——时间戳是 13 天前的原话查得到（Claude Code、agy 各一句）", async () => {
  const w = workspace();
  expect([await checkQuote(w, Q.claude13), await checkQuote(w, Q.agy13)]).toEqual([FOUND, FOUND]);
});

it("第 2 条：默认 14 天——#320 原有的两份对话（没有时间戳、文件刚写）里的原话照旧查得到", async () => {
  const w = workspace();
  expect([await checkQuote(w, OWNER.zhCard), await checkQuote(w, OWNER.enExport)]).toEqual([FOUND, FOUND]);
});

it("第 2 条：用参数把天数改成 30（--days 30），同一份缓存里 15 天前的原话又查得到", async () => {
  const w = workspace();
  const opts = { args: ["--days", "30"] };
  expect([await checkQuote(w, Q.claude15, opts), await checkQuote(w, Q.agy15, opts)]).toEqual([FOUND, FOUND]);
});

it("第 2 条：时间推移不用重建——同一份缓存，把「现在」往后拨 2 天（--now），12 天前的那句查不到了，1 天前的照旧查得到；拨完再 update 不重读对话", async () => {
  const w = workspace();
  const before = [await checkQuote(w, Q.claude12), await checkQuote(w, Q.agy12)];
  const later = { args: ["--now", new Date(now + 2 * DAY_MS).toISOString()] };
  const rerun = await updateOk(w, later);
  const after = {
    twelveDays: [await checkQuote(w, Q.claude12, later), await checkQuote(w, Q.agy12, later)],
    oneDay: [await checkQuote(w, Q.claude1, later), await checkQuote(w, Q.agy1, later)],
  };
  expect({ before, bytesReadAfterShift: rerun.bytesRead, after }).toEqual({
    before: [FOUND, FOUND],
    bytesReadAfterShift: 0,
    after: { twelveDays: [NOT_FOUND, NOT_FOUND], oneDay: [FOUND, FOUND] },
  });
});
