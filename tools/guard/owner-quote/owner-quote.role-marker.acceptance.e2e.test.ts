// #371 验收预写（307-5）：第 1 条「认记号」。
// 第一条交办人消息（照 #318 的挑话规则挑出来的第一条）去掉开头空白后以 `[orca-board:role]` 开头的，算角色对话，
// 整份对话里每一句（包括后面追加的）都不进原话库；同样内容放进没有记号的对话照旧查得到；
// 记号在第一条消息中间、或在第二条消息开头的，不算角色对话。
// 只测外面看得到的：`node tools/guard/owner-quote/owner-quote.ts update|check` 的退出码和那一行 JSON。
// 夹具摆法、子进程环境、工人要提供的参数见 owner-quote-role-test-fixture.ts；这里不用任何新参数。
// 第 6 条（真实效果）负责人量，第 7 条（check 和 CI）判单时看，都不写成测试。
import { afterAll, beforeAll, expect, it } from "vitest";
import { OWNER, removeWorkspace } from "./owner-quote-test-fixture.ts";
import {
  FOUND,
  NOT_FOUND,
  ROLE_MARKER,
  appendOwnerTurn,
  checkQuote,
  createRoleWorkspace,
  expectedSelfCheck,
  firstOwnerMessage,
  selfCheckProbes,
  updateOk,
  writeAgyConversation,
  writeClaudeConversation,
  type Conversation,
  type OwnerTurn,
  type Probe,
  type RoleWorkspace,
} from "./owner-quote-role-test-fixture.ts";

const Q = {
  claudePrompt: "你负责把仓库里所有过期的依赖版本列成一张表，每一行写清当前版本、最新版本和升级要改的地方",
  claudeLater: "表格做完以后按影响大小排个序，先处理会让构建失败的那几项，其余的放到下周的计划里慢慢改",
  claudeAppended: "顺便检查一下锁文件是不是跟清单对得上，对不上的地方单独列出来，不要自己动手去重新生成",
  realPrompt: "请按照公开文档里的安装步骤在一台干净的机器上从头装一遍，每一步截下终端输出贴进记录里",
  realLater: "装完以后照着快速上手那一节跑一遍示例项目，哪一步跟文档写的不一样就在旁边用红字标出来",
  agyPrompt: "把接口文档里每个返回字段的类型和示例值核对一遍，发现文档和实际返回不一致的统一记到表里",
  agyLater: "核对的时候顺带看看错误码那一节，凡是文档里写了但代码里从来不会返回的错误码都要列出来",
  agyAppended: "最后把核对结果按接口分组整理成一份清单，每组开头写一句结论，说明这一组要不要改文档",
  claudeMidFirst: "登录页的验证码输错三次以后要锁住十分钟，锁住期间按钮变灰并且显示还剩多少秒可以再试",
  claudeMidLater: "忘记密码的邮件里链接只能用一次，点过以后再点要提示已经失效，并给出重新申请的入口",
  claudeSecondFirst: "搜索框输入的时候不要每敲一个字就发请求，停顿半秒以后再查，并且把上一次没回来的请求取消掉",
  claudeSecondMarked: "搜索结果为空的时候给出两三个相近的关键词建议，点一下就能直接用那个词重新搜索一遍",
  agyMidFirst: "上传头像的时候先在浏览器里裁成正方形再传，超过两兆的图片自动压缩，不要让用户自己去处理",
  agyMidLater: "头像换完以后旧图片在服务器上保留七天再删，这期间用户可以在设置里一键换回原来的那一张",
  agySecondFirst: "消息列表里未读的消息左边加一个小圆点，点开以后圆点消失，全部已读的按钮放在列表的最上方",
  agySecondMarked: "消息超过三十天自动归档，归档后的消息不出现在列表里，但是搜索的时候仍然能够搜得出来",
} as const;

const MID_PREFIX = `先说明一下：派给助手的提示开头会带 ${ROLE_MARKER} 这个记号，这次是我自己在说话。`;

/** 记号行（后面跟一个空格和角色名），marked 为 false 时去掉这一行，其余一字不差。 */
function roleFirst(marked: boolean, roleName: string, body: string): string {
  return marked ? `${ROLE_MARKER} ${roleName}\n${body}` : body;
}

interface Built {
  readonly ws: RoleWorkspace;
  readonly convs: Record<"claude" | "real" | "agy" | "claudeMid" | "claudeSecond" | "agyMid" | "agySecond", Conversation>;
}

/** marked：三份角色对话带不带记号（其余内容一字不差）；另外四份「记号位置不对」的对话两个工作区都一样。 */
function build(marked: boolean): Built {
  const ws = createRoleWorkspace();
  const at = Date.now() - 3_600_000;
  const t = (text: string): OwnerTurn => ({ text, at });
  const convs = {
    claude: writeClaudeConversation(ws, {
      sessionId: "3f1a7c52-8d64-4e09-b2a1-6c9e0d4f7b13",
      cwd: "/tmp/role-repo/deps",
      turns: [t(roleFirst(marked, "deps-auditor", Q.claudePrompt)), t(Q.claudeLater)],
    }),
    real: writeClaudeConversation(ws, {
      sessionId: "9b2e4d71-0c35-4a86-9f17-2d8b6e3c5a40",
      cwd: "/tmp/role-repo/install",
      turns: [t(roleFirst(marked, "install-tester", Q.realPrompt)), t(Q.realLater)],
      realisticOpening: true,
    }),
    agy: writeAgyConversation(ws, {
      sessionId: "c5d8e2f0-7a19-4b3c-8e64-1f0a9b7d2c56",
      turns: [t(roleFirst(marked, "api-doc-checker", Q.agyPrompt)), t(Q.agyLater)],
    }),
    claudeMid: writeClaudeConversation(ws, {
      sessionId: "4e7b1c90-5f28-4d63-a0b9-8c1d3e5f7a24",
      cwd: "/tmp/app-repo/login",
      turns: [t(`${MID_PREFIX}${Q.claudeMidFirst}`), t(Q.claudeMidLater)],
    }),
    claudeSecond: writeClaudeConversation(ws, {
      sessionId: "a1c3e5f7-2b4d-4f68-9a0c-1e3f5b7d9c82",
      cwd: "/tmp/app-repo/search",
      turns: [t(Q.claudeSecondFirst), t(`${ROLE_MARKER} search-helper\n${Q.claudeSecondMarked}`)],
    }),
    agyMid: writeAgyConversation(ws, {
      sessionId: "6d9f2b48-3e71-4c05-b8a2-7f4e1c0d9b35",
      turns: [t(`${MID_PREFIX}${Q.agyMidFirst}`), t(Q.agyMidLater)],
    }),
    agySecond: writeAgyConversation(ws, {
      sessionId: "e8a0c2d4-6f13-4b57-9d8e-3a5c7f9b1d06",
      turns: [t(Q.agySecondFirst), t(`${ROLE_MARKER} inbox-helper\n${Q.agySecondMarked}`)],
    }),
  };
  return { ws, convs };
}

let marked: Built | undefined;
let unmarked: Built | undefined;

beforeAll(async () => {
  marked = build(true);
  unmarked = build(false);
  await updateOk(marked.ws);
  await updateOk(unmarked.ws);
});

afterAll(() => {
  removeWorkspace(marked?.ws);
  removeWorkspace(unmarked?.ws);
});

function get(b: Built | undefined): Built {
  if (b === undefined) throw new Error("夹具没建好");
  return b;
}

type ConvKey = keyof Built["convs"];

interface ProbeSpec {
  readonly label: string;
  readonly quote: string;
  readonly conv: ConvKey;
}

/** 三份角色对话里的每一句（Claude Code 普通开头、Claude Code 真实开头、agy）。 */
const ROLE_PROBES: readonly ProbeSpec[] = [
  { label: "Claude Code 角色对话：第一条消息里记号行后面的提示", quote: Q.claudePrompt, conv: "claude" },
  { label: "Claude Code 角色对话：后面的消息", quote: Q.claudeLater, conv: "claude" },
  { label: "Claude Code 角色对话（开头有 isMeta、只有系统提醒的记录，第一条消息里系统提醒排在前面）：第一条消息里的提示", quote: Q.realPrompt, conv: "real" },
  { label: "Claude Code 角色对话（同上真实开头）：后面的消息", quote: Q.realLater, conv: "real" },
  { label: "agy 角色对话：第一条消息里记号行后面的提示", quote: Q.agyPrompt, conv: "agy" },
  { label: "agy 角色对话：后面的消息", quote: Q.agyLater, conv: "agy" },
];

/** 记号位置不对的四份对话里的每一句（两个工作区内容一样）。 */
const MISPLACED_PROBES: readonly ProbeSpec[] = [
  { label: "Claude Code：记号在第一条消息中间——第一条", quote: Q.claudeMidFirst, conv: "claudeMid" },
  { label: "Claude Code：记号在第一条消息中间——后面的消息", quote: Q.claudeMidLater, conv: "claudeMid" },
  { label: "Claude Code：记号在第二条消息开头——第一条", quote: Q.claudeSecondFirst, conv: "claudeSecond" },
  { label: "Claude Code：记号在第二条消息开头——第二条", quote: Q.claudeSecondMarked, conv: "claudeSecond" },
  { label: "agy：记号在第一条消息中间——第一条", quote: Q.agyMidFirst, conv: "agyMid" },
  { label: "agy：记号在第一条消息中间——后面的消息", quote: Q.agyMidLater, conv: "agyMid" },
  { label: "agy：记号在第二条消息开头——第一条", quote: Q.agySecondFirst, conv: "agySecond" },
  { label: "agy：记号在第二条消息开头——第二条", quote: Q.agySecondMarked, conv: "agySecond" },
];

function probesOf(b: Built, specs: readonly ProbeSpec[]): Probe[] {
  return specs.map((s) => ({ label: s.label, quote: s.quote, conv: b.convs[s.conv] }));
}

it("第 1 条：夹具自检——每句要查的原话都被 #318 的挑话规则挑成交办人的话，参考比对查得到、去掉所在对话后查不到（两个工作区都是）", () => {
  const all = [...ROLE_PROBES, ...MISPLACED_PROBES];
  for (const b of [get(marked), get(unmarked)]) {
    const probes = probesOf(b, all);
    expect(selfCheckProbes(b.ws, Object.values(b.convs), probes)).toEqual(expectedSelfCheck(probes));
  }
});

it("第 1 条：夹具自检——带记号的工作区里三份角色对话挑出的第一条交办人消息以记号开头，不带记号的工作区里同一条去掉记号行后一字不差", () => {
  const m = get(marked);
  const u = get(unmarked);
  const firsts = (b: Built): string[] =>
    [b.convs.claude, b.convs.real, b.convs.agy].map(firstOwnerMessage);
  expect(firsts(m).map((text) => text.startsWith(`${ROLE_MARKER} `))).toEqual([true, true, true]);
  expect(firsts(m).map((text) => text.slice(text.indexOf("\n") + 1))).toEqual(firsts(u));
});

it.each(ROLE_PROBES)("第 1 条：第一条交办人消息以记号开头的对话，其中每一句都查不到（退出码 0）：$label", async (spec) => {
  const b = get(marked);
  expect(await checkQuote(b.ws, spec.quote)).toEqual(NOT_FOUND);
});

it.each(ROLE_PROBES)("第 1 条：同样内容放进没有记号的对话，照旧查得到（退出码 1）：$label", async (spec) => {
  const b = get(unmarked);
  expect(await checkQuote(b.ws, spec.quote)).toEqual(FOUND);
});

it.each(MISPLACED_PROBES)("第 1 条：记号不在第一条消息开头的不算角色对话，原话照旧查得到（退出码 1）：$label", async (spec) => {
  const b = get(marked);
  expect(await checkQuote(b.ws, spec.quote)).toEqual(FOUND);
});

it("第 1 条：#320 原有的两份对话（没有记号）里的原话照旧查得到", async () => {
  const b = get(marked);
  expect([await checkQuote(b.ws, OWNER.zhCard), await checkQuote(b.ws, OWNER.zhMoney)]).toEqual([FOUND, FOUND]);
});

it("第 1 条：建库以后角色对话又追加了消息（Claude Code、agy 各一句），update 之后追加的这几句也查不到；没有记号的同样对话里查得到", async () => {
  const at = Date.now() - 60_000;
  for (const b of [get(marked), get(unmarked)]) {
    appendOwnerTurn(b.convs.claude, { text: Q.claudeAppended, at });
    appendOwnerTurn(b.convs.agy, { text: Q.agyAppended, at });
    await updateOk(b.ws);
  }
  const m = get(marked);
  const u = get(unmarked);
  const appendedProbes: Probe[] = [
    { label: "Claude Code 追加的一句", quote: Q.claudeAppended, conv: m.convs.claude },
    { label: "agy 追加的一句", quote: Q.agyAppended, conv: m.convs.agy },
  ];
  expect(selfCheckProbes(m.ws, Object.values(m.convs), appendedProbes)).toEqual(expectedSelfCheck(appendedProbes));
  expect({
    marked: [await checkQuote(m.ws, Q.claudeAppended), await checkQuote(m.ws, Q.agyAppended)],
    unmarked: [await checkQuote(u.ws, Q.claudeAppended), await checkQuote(u.ws, Q.agyAppended)],
  }).toEqual({ marked: [NOT_FOUND, NOT_FOUND], unmarked: [FOUND, FOUND] });
});
