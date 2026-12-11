// #473 验收预写（#392 乙）：原话库不收 hc 外壳转来的消息。
//
// 别的终端经 herdr-core（hc）转来的消息，在对话记录里是交办人消息，外面包着 `<hc from="…" …>…</hc>`。
// 原话库读对话时，交办人消息里成对的 hc 外壳整段（开头标记、里面的内容、结束标记）不收；外壳之外交办人自己打的字照收；
// 只有开头标记、没有 `</hc>` 的照旧整条收；角色记号的认法不变（#371）。
//
// 只测外面看得到的：`node tools/guard/owner-quote/owner-quote.ts update|check` 的退出码和那一行 JSON、缓存目录里的字节、两路输出。
// 夹具摆法、子进程环境见 owner-quote-role-test-fixture.ts（HOME、XDG 路径、缓存目录都在临时目录下，不读本机真实对话和缓存）。
// 两个工作区内容一字不差，只差在 hc 外壳：
//   - hc 工作区：消息带外壳；
//   - plain 工作区：同样的消息把开头标记和 `</hc>` 两个标记删掉（标记里外的字、空白、换行原样留着）。
// plain 工作区里查得到、hc 工作区里查不到，才说明是外壳让它不进库。
//
// 第 7 条（旧库自动失效）、第 9 条（check 和 CI）不写成测试。
// 写测试时用现在的代码已经能过的：第 2 条外壳之外的句子查得到、第 3 条、第 4 条（两半都是）、第 6 条、各条里 plain 工作区的对照。
import { readFileSync } from "node:fs";
import { relative } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  FOUND,
  NOT_FOUND,
  ROLE_MARKER,
  appendOwnerTurn,
  checkQuote,
  createRoleWorkspace,
  expectedSelfCheck,
  probeOf,
  runSub,
  selfCheckProbes,
  updateOk,
  writeAgyConversation,
  writeClaudeConversation,
  type Conversation,
  type OwnerTurn,
  type Probe,
  type RoleWorkspace,
} from "./owner-quote-role-test-fixture.ts";
import { OWNER, listCacheFiles, quoteWindows, removeWorkspace, unicodeEscape, type CliRun } from "./owner-quote-test-fixture.ts";

/** 夹具里造的句子，每句只出现在一份对话里。 */
const S = {
  // 第 1 条：整条是 hc 外壳（三种写法 × 两种格式）
  claudeFrom: "把周末值班表改成按月轮换，每个人一个月最多排两次，节假日那几天单独再排一张表",
  claudeReach: "打印小票的时候店名放在最上面居中，下面一行是门店地址，再下面才是这一单的商品明细",
  claudePadded: "仓库里的旧图片统一转成新的压缩格式，转完以后对比一下体积，省不到一成的就别换了",
  agyFrom: "会员积分到年底清零之前提前一个月发短信提醒，短信里写清楚还剩多少分和能换什么东西",
  agyReach: "地图页面默认显示用户所在的城市，定位失败的时候退回到上一次选过的城市，别直接报错",
  agyPadded: "日历视图里周末两天的格子用浅一点的底色，今天那一格加粗边框，过去的日子文字变成灰色",
  // 第 2 条：外壳前后还有交办人自己打的字
  claudeBefore: "先说一句我自己的想法：报销单上传发票照片以后要自动识别金额，识别不出来再让人手填",
  claudeInside: "评审意见里提到的三处命名问题都改掉，函数名统一用动词开头，常量全部改成大写加下划线",
  claudeAfter: "另外我补一句：报销审批超过三天没人处理的，自动提醒审批人的上级，抄送给申请人本人",
  agyBefore: "我这边先插一句：课程表导出的时候每节课要带上教室编号，换教室的那几节课用红色标出来",
  agyInside: "接口超时的重试最多三次，每次间隔翻倍，三次都失败以后把请求内容记到失败队列里等人工处理",
  agyAfter: "还有就是：课程表里老师请假的那几节要显示代课老师的名字，鼠标放上去能看到请假的原因",
  // 第 3 条：只有开头标记、没有 </hc>
  claudeUnclosed: "购物车里的商品超过三十天没结账就自动移到收藏夹，移过去之前在页面顶上提示一次",
  agyUnclosed: "图书借阅到期前三天发一条提醒，逾期以后每天加收一毛钱，最多收到这本书定价的一半",
  // 第 4 条：hc 外壳包着角色记号的第一条消息
  claudeRoleInner: "你负责把前端所有表单的校验提示统一改成在输入框下方显示，红色小字，提交时滚动到第一个错处",
  claudeRoleLater: "表单改完以后再把注册页的密码强度条也做了，弱中强三档，分别用红黄绿三种颜色显示出来",
  agyRoleInner: "你负责梳理后台定时任务的清单，每个任务写清楚多久跑一次、跑一次大概要多久、失败了找谁",
  agyRoleLater: "清单整理好以后把半年没跑过的定时任务单独列出来，问清楚负责人以后再决定要不要下线",
  // 第 4 条：第一条消息是没记号的 hc 外壳
  claudeUnmarkedInner: "协调那边转来一条进度：库存同步脚本已经改完，正在跑全量对账，预计今晚之前出结果",
  claudeUnmarkedLater: "我看了一下对账结果，差异超过一百件的商品先别自动修正，整理成清单发给仓库主管确认",
  agyUnmarkedInner: "另一个终端发来的消息说：日志清理任务已经上线，每天凌晨三点跑，保留最近三十天的日志",
  agyUnmarkedLater: "日志清理以后磁盘用量要每周统计一次，超过八成的机器发告警，告警里带上占用最多的目录",
  // 第 1 条：建库以后才追加进对话的 hc 外壳消息
  claudeAppended: "新加的需求：发票抬头支持保存多个，开票的时候从下拉框里选，默认选上一次用过的那一个",
  agyAppended: "后续安排：周会改到每周二下午，会前一天把议题发到群里，没有议题的那一周就直接取消",
} as const;

type SentenceKey = keyof typeof S;

/** 三种开头标记：只有 from；from 加 reach（跟 hc 说明里的写法一样）；另一个 from 值（配外壳前后的空白和换行用）。 */
const OPEN = {
  from: `<hc from="t3 lead">`,
  reach: `<hc from="t7 lead-demo" reach="hc send t7 when done or stuck">`,
  padded: `<hc from="t12 coordinator">`,
} as const;
const CLOSE = "</hc>";

type Shape = "hc" | "plain";

/** hc 工作区里是「开头标记 + 内容 + </hc>」；plain 工作区里只删掉两个标记，内容原样。 */
function wrap(shape: Shape, open: string, inner: string): string {
  return shape === "hc" ? `${open}${inner}${CLOSE}` : inner;
}

/** 整条是外壳的三种写法。 */
function fromOnly(shape: Shape, sentence: string): string {
  return wrap(shape, OPEN.from, sentence);
}
function withReach(shape: Shape, sentence: string): string {
  return wrap(shape, OPEN.reach, `\n${sentence}\n`);
}
function padded(shape: Shape, sentence: string): string {
  return `\n  \n\t${wrap(shape, OPEN.padded, `\n\n  ${sentence}\n\n`)}\t \n\n`;
}

/** 外壳前后都有交办人自己打的字。 */
function mixed(shape: Shape, before: string, inside: string, after: string): string {
  return `${before}\n\n${wrap(shape, OPEN.reach, `\n${inside}\n`)}\n\n${after}`;
}

/** 只有开头标记、没有 </hc>（plain 工作区里连开头标记也删掉）。 */
function unclosed(shape: Shape, sentence: string): string {
  return shape === "hc" ? `${OPEN.from}\n${sentence}\n` : `\n${sentence}\n`;
}

/** 外壳里第一行是角色记号。 */
function roleDispatch(shape: Shape, roleName: string, sentence: string): string {
  return wrap(shape, OPEN.reach, `${ROLE_MARKER} ${roleName}\n${sentence}\n`);
}

const CONV_KEYS = [
  "claudeFrom",
  "claudeReach",
  "claudePadded",
  "agyFrom",
  "agyReach",
  "agyPadded",
  "claudeMixed",
  "agyMixed",
  "claudeUnclosed",
  "agyUnclosed",
  "claudeRole",
  "agyRole",
  "claudeUnmarked",
  "agyUnmarked",
] as const;

type ConvKey = (typeof CONV_KEYS)[number];

interface Built {
  readonly shape: Shape;
  readonly ws: RoleWorkspace;
  readonly convs: Record<ConvKey, Conversation>;
}

/** at：每条消息的时间戳（两个工作区用同一个，文件才能一字不差）。 */
function build(shape: Shape, at: number): Built {
  const ws = createRoleWorkspace();
  const t = (text: string): OwnerTurn => ({ text, at });
  const claude = (sessionId: string, cwd: string, turns: readonly string[], realisticOpening = false): Conversation =>
    writeClaudeConversation(ws, { sessionId, cwd, turns: turns.map(t), realisticOpening });
  const agy = (sessionId: string, turns: readonly string[]): Conversation => writeAgyConversation(ws, { sessionId, turns: turns.map(t) });
  // agy 真实记录里 hc 外壳在 <USER_REQUEST> 里自成一段：前后各一个换行。
  const agyBlock = (text: string): string => `\n${text}\n`;
  const convs: Record<ConvKey, Conversation> = {
    claudeFrom: claude("1d4f7a20-3c95-4e81-b6d2-9a0e5c7b3f14", "/tmp/hc-repo/duty", [fromOnly(shape, S.claudeFrom)]),
    // 真实开头：先一条 isMeta、一条只有系统提醒的记录，第一条消息是 content 数组、系统提醒块排在外壳前面。
    claudeReach: claude("2e5a8b31-4da6-4f92-87e3-0b1f6d8c4a25", "/tmp/hc-repo/receipt", [withReach(shape, S.claudeReach)], true),
    claudePadded: claude("3f6b9c42-5eb7-4a03-98f4-1c2a7e9d5b36", "/tmp/hc-repo/images", [padded(shape, S.claudePadded)]),
    agyFrom: agy("4a7c0d53-6fc8-4b14-a905-2d3b8f0e6c47", [agyBlock(fromOnly(shape, S.agyFrom))]),
    agyReach: agy("5b8d1e64-70d9-4c25-ba16-3e4c9a1f7d58", [agyBlock(withReach(shape, S.agyReach))]),
    agyPadded: agy("6c9e2f75-81ea-4d36-8b27-4f5d0b2a8e69", [padded(shape, S.agyPadded)]),
    claudeMixed: claude("7d0f3a86-92fb-4e47-9c38-5a6e1c3b9f70", "/tmp/hc-repo/expense", [mixed(shape, S.claudeBefore, S.claudeInside, S.claudeAfter)]),
    agyMixed: agy("8e1a4b97-a30c-4f58-8d49-6b7f2d4c0a81", [mixed(shape, S.agyBefore, S.agyInside, S.agyAfter)]),
    claudeUnclosed: claude("9f2b5ca8-b41d-4069-9e5a-7c803e5d1b92", "/tmp/hc-repo/cart", [unclosed(shape, S.claudeUnclosed)]),
    agyUnclosed: agy("a03c6db9-c52e-417a-8f6b-8d914f6e2ca3", [agyBlock(unclosed(shape, S.agyUnclosed))]),
    claudeRole: claude("b14d7eca-d63f-428b-907c-9ea2507f3db4", "/tmp/hc-repo/forms", [
      roleDispatch(shape, "worker.simple demo-forms", S.claudeRoleInner),
      S.claudeRoleLater,
    ]),
    agyRole: agy("c25e8fdb-e740-439c-a18d-afb3618a4ec5", [agyBlock(roleDispatch(shape, "worker.simple demo-cron", S.agyRoleInner)), S.agyRoleLater]),
    claudeUnmarked: claude("d36f90ec-f851-44ad-b29e-b0c4729b5fd6", "/tmp/hc-repo/stock", [fromOnly(shape, S.claudeUnmarkedInner), S.claudeUnmarkedLater]),
    agyUnmarked: agy("e470a1fd-0962-45be-83af-c1d583ac60e7", [agyBlock(withReach(shape, S.agyUnmarkedInner)), S.agyUnmarkedLater]),
  };
  return { shape, ws, convs };
}

let hcBuilt: Built | undefined;
let plainBuilt: Built | undefined;

beforeAll(async () => {
  const at = Date.now() - 3_600_000;
  hcBuilt = build("hc", at);
  plainBuilt = build("plain", at);
  await updateOk(hcBuilt.ws);
  await updateOk(plainBuilt.ws);
});

afterAll(() => {
  removeWorkspace(hcBuilt?.ws);
  removeWorkspace(plainBuilt?.ws);
});

function get(b: Built | undefined): Built {
  if (b === undefined) throw new Error("夹具没建好");
  return b;
}

interface ProbeSpec {
  readonly label: string;
  readonly key: SentenceKey;
  readonly conv: ConvKey;
}

const WHOLE_HC: readonly ProbeSpec[] = [
  { label: "Claude Code，外壳只有 from", key: "claudeFrom", conv: "claudeFrom" },
  { label: "Claude Code，外壳带 from 和 reach（真实开头，系统提醒块排在前面）", key: "claudeReach", conv: "claudeReach" },
  { label: "Claude Code，外壳前后有空白和换行", key: "claudePadded", conv: "claudePadded" },
  { label: "agy，外壳只有 from", key: "agyFrom", conv: "agyFrom" },
  { label: "agy，外壳带 from 和 reach", key: "agyReach", conv: "agyReach" },
  { label: "agy，外壳前后有空白和换行", key: "agyPadded", conv: "agyPadded" },
];

const MIXED_OUTSIDE: readonly ProbeSpec[] = [
  { label: "Claude Code，外壳前面那句", key: "claudeBefore", conv: "claudeMixed" },
  { label: "Claude Code，外壳后面那句", key: "claudeAfter", conv: "claudeMixed" },
  { label: "agy，外壳前面那句", key: "agyBefore", conv: "agyMixed" },
  { label: "agy，外壳后面那句", key: "agyAfter", conv: "agyMixed" },
];

const MIXED_INSIDE: readonly ProbeSpec[] = [
  { label: "Claude Code，外壳里那句", key: "claudeInside", conv: "claudeMixed" },
  { label: "agy，外壳里那句", key: "agyInside", conv: "agyMixed" },
];

const UNCLOSED: readonly ProbeSpec[] = [
  { label: "Claude Code", key: "claudeUnclosed", conv: "claudeUnclosed" },
  { label: "agy", key: "agyUnclosed", conv: "agyUnclosed" },
];

const ROLE_SKIPPED: readonly ProbeSpec[] = [
  { label: "Claude Code，外壳里记号后面的提示", key: "claudeRoleInner", conv: "claudeRole" },
  { label: "Claude Code，后面交办人自己打的话", key: "claudeRoleLater", conv: "claudeRole" },
  { label: "agy，外壳里记号后面的提示", key: "agyRoleInner", conv: "agyRole" },
  { label: "agy，后面交办人自己打的话", key: "agyRoleLater", conv: "agyRole" },
];

const UNMARKED_LATER: readonly ProbeSpec[] = [
  { label: "Claude Code", key: "claudeUnmarkedLater", conv: "claudeUnmarked" },
  { label: "agy", key: "agyUnmarkedLater", conv: "agyUnmarked" },
];

const UNMARKED_INNER: readonly ProbeSpec[] = [
  { label: "Claude Code，外壳只有 from", key: "claudeUnmarkedInner", conv: "claudeUnmarked" },
  { label: "agy，外壳带 from 和 reach", key: "agyUnmarkedInner", conv: "agyUnmarked" },
];

const ALL_PROBES: readonly ProbeSpec[] = [
  ...WHOLE_HC,
  ...MIXED_OUTSIDE,
  ...MIXED_INSIDE,
  ...UNCLOSED,
  ...ROLE_SKIPPED,
  ...UNMARKED_LATER,
  ...UNMARKED_INNER,
];

function probesOf(b: Built, specs: readonly ProbeSpec[]): Probe[] {
  return specs.map((s) => ({ label: s.label, quote: S[s.key], conv: b.convs[s.conv] }));
}

it("夹具自检（各条共用）——plain 工作区（没有 hc 标记）里每句都被 #318 的挑话规则挑成交办人的话，参考比对查得到、去掉所在对话后查不到", () => {
  const b = get(plainBuilt);
  const probes = probesOf(b, ALL_PROBES);
  expect(selfCheckProbes(b.ws, Object.values(b.convs), probes)).toEqual(expectedSelfCheck(probes));
});

it("夹具自检（各条共用）——两个工作区的对话文件只差在 hc 的开头标记和 </hc> 上", () => {
  const h = get(hcBuilt);
  const p = get(plainBuilt);
  // 对话文件是 JSON Lines，标记里的引号在文件里是转义过的。
  const tags = [...Object.values(OPEN), CLOSE].map((tag) => JSON.stringify(tag).slice(1, -1));
  const strip = (text: string): string => tags.reduce((acc, tag) => acc.split(tag).join(""), text);
  const keys = [...CONV_KEYS];
  const differ = keys.filter((k) => strip(readFileSync(h.convs[k].file, "utf8")) !== readFileSync(p.convs[k].file, "utf8"));
  const hasTag = keys.filter((k) => readFileSync(h.convs[k].file, "utf8").includes("<hc "));
  expect({ differ, hasTag }).toEqual({ differ: [], hasTag: keys });
});

it.each(WHOLE_HC)("第 1 条：一条交办人消息整条是 hc 外壳，里面的句子查不到（退出码 0）：$label", async (spec) => {
  expect(await checkQuote(get(hcBuilt).ws, S[spec.key])).toEqual(NOT_FOUND);
});

it.each(WHOLE_HC)("第 1 条：同一句放在没有外壳的交办人消息里，照旧查得到（退出码 1）：$label", async (spec) => {
  expect(await checkQuote(get(plainBuilt).ws, S[spec.key])).toEqual(FOUND);
});

it.each(MIXED_OUTSIDE)("第 2 条：一条消息里 hc 外壳之外交办人自己打的句子查得到（退出码 1）：$label", async (spec) => {
  expect(await checkQuote(get(hcBuilt).ws, S[spec.key])).toEqual(FOUND);
});

it.each(MIXED_INSIDE)("第 2 条：同一条消息里 hc 外壳里面的句子查不到（退出码 0）：$label", async (spec) => {
  expect(await checkQuote(get(hcBuilt).ws, S[spec.key])).toEqual(NOT_FOUND);
});

it.each(MIXED_INSIDE)("第 2 条：对照——同一条消息去掉两个 hc 标记后，原来外壳里的句子查得到（退出码 1）：$label", async (spec) => {
  expect(await checkQuote(get(plainBuilt).ws, S[spec.key])).toEqual(FOUND);
});

it.each(UNCLOSED)("第 3 条：只有开头标记、没有 </hc> 的消息，里面的句子照旧查得到（退出码 1）：$label", async (spec) => {
  expect(await checkQuote(get(hcBuilt).ws, S[spec.key])).toEqual(FOUND);
});

it.each(ROLE_SKIPPED)("第 4 条：第一条交办人消息是 hc 外壳包着角色记号，整份对话照旧跳过，查不到（退出码 0）：$label", async (spec) => {
  expect(await checkQuote(get(hcBuilt).ws, S[spec.key])).toEqual(NOT_FOUND);
});

it.each(UNMARKED_LATER)("第 4 条：第一条交办人消息是没记号的 hc 外壳，不算角色对话，后面交办人自己打的句子查得到（退出码 1）：$label", async (spec) => {
  expect(await checkQuote(get(hcBuilt).ws, S[spec.key])).toEqual(FOUND);
});

it.each(UNMARKED_INNER)("第 1、4 条：第一条交办人消息是没记号的 hc 外壳，外壳里的句子查不到（退出码 0）：$label", async (spec) => {
  expect(await checkQuote(get(hcBuilt).ws, S[spec.key])).toEqual(NOT_FOUND);
});

it("第 1 条：#320 原有的两份对话（没有外壳）里的原话照旧查得到", async () => {
  const b = get(hcBuilt);
  expect([await checkQuote(b.ws, OWNER.zhCard), await checkQuote(b.ws, OWNER.zhMoney)]).toEqual([FOUND, FOUND]);
});

it("第 1 条：建库以后对话又追加了一条整条是 hc 外壳的交办人消息（Claude Code、agy 各一条），update 之后查不到；去掉两个标记的同样消息查得到", async () => {
  const at = Date.now() - 60_000;
  for (const b of [get(hcBuilt), get(plainBuilt)]) {
    appendOwnerTurn(b.convs.claudeFrom, { text: withReach(b.shape, S.claudeAppended), at });
    appendOwnerTurn(b.convs.agyFrom, { text: `\n${fromOnly(b.shape, S.agyAppended)}\n`, at });
    await updateOk(b.ws);
  }
  const h = get(hcBuilt);
  const p = get(plainBuilt);
  expect({
    hc: [await checkQuote(h.ws, S.claudeAppended), await checkQuote(h.ws, S.agyAppended)],
    plain: [await checkQuote(p.ws, S.claudeAppended), await checkQuote(p.ws, S.agyAppended)],
  }).toEqual({ hc: [NOT_FOUND, NOT_FOUND], plain: [FOUND, FOUND] });
});

/** 一句话本身和其中任意连续 6 个字，按 UTF-8 原样、JSON 转义、\uXXXX 全转义（大小写两种）四种写法。 */
function needlesOf(sentence: string): { readonly window: string; readonly bytes: Buffer }[] {
  return quoteWindows(sentence).flatMap((window) =>
    [window, JSON.stringify(window).slice(1, -1), unicodeEscape(window, false), unicodeEscape(window, true)].map((text) => ({
      window,
      bytes: Buffer.from(text, "utf8"),
    })),
  );
}

/** 跟夹具里任何一句都不沾边的文字。 */
const CLEAN_TEXT = "这段说明只讲了构建脚本的参数顺序，跟上面那些需求都没有关系，查的时候应该什么也查不到。";

function stripLeadingSlash(path: string): string {
  return path.replace(/^\/+/u, "");
}

it("第 6 条：用 hc 外壳夹具建库、查过以后，缓存目录里搜不到夹具里任何一句（外壳里外都算）和其中任意连续 6 个字；update、check 两路输出里没有这些句子，也没有对话根目录、缓存目录的路径", async () => {
  const b = get(hcBuilt);
  const runs: CliRun[] = [
    await runSub(b.ws, "update", ""),
    await runSub(b.ws, "check", probeOf(S.claudeAfter)),
    await runSub(b.ws, "check", CLEAN_TEXT),
  ];
  expect(runs.map((r) => r.exitCode), runs.map((r) => r.stderr).join("\n")).toEqual([0, 1, 0]);

  const sentences = Object.values(S);
  const files = listCacheFiles(b.ws.cacheDir).map((path) => ({ rel: relative(b.ws.cacheDir, path), bytes: readFileSync(path) }));
  expect(files.reduce((sum, f) => sum + f.bytes.length, 0)).toBeGreaterThan(0);
  const cacheLeaks = sentences.flatMap((sentence) =>
    needlesOf(sentence).flatMap((n) => files.filter((f) => f.bytes.includes(n.bytes)).map((f) => `${f.rel}：${n.window}`)),
  );

  const paths = [b.ws.dir, b.ws.claudeRoot, b.ws.agyRoot, b.ws.cacheDir].map(stripLeadingSlash);
  const outputLeaks = runs.flatMap((run, i) => {
    const text = `${run.stdout}\n${run.stderr}`;
    const quoteHits = sentences.flatMap(quoteWindows).filter((w) => text.includes(w));
    const pathHits = paths.filter((p) => text.includes(p));
    return [...quoteHits, ...pathHits].map((hit) => `第 ${String(i + 1)} 次运行：${hit}`);
  });
  expect({ cacheLeaks: [...new Set(cacheLeaks)], outputLeaks }).toEqual({ cacheLeaks: [], outputLeaks: [] });
});
