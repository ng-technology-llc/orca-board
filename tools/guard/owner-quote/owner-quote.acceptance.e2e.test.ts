// #320 验收预写（307-3）：第 1 条「建库后，夹带交办人原话的查到、只引用 AI 回话/工具结果/零星同字的查不到」。
// 只测外面看得到的：`node tools/guard/owner-quote/owner-quote.ts update|check --roots … --cache-dir …` 的退出码和那一行 JSON。
// 夹具摆法、子进程环境见 owner-quote-test-fixture.ts。期望值用 #318 挪进 @orca-board/leak-scan 的
// 挑话函数和原话比对（默认阈值）对同一份夹具算出来（小单「判法跟 307-1 挪过去的比对一致」）。
// 第 5 条（本机真实耗时）由负责人量，第 7 条（check 和 CI 全绿）判单时看，都不写成测试；第 6 条见 owner-quote.output-privacy.acceptance.e2e.test.ts。
import { afterAll, beforeAll, expect, it } from "vitest";
import {
  NEGATIVES,
  POSITIVES,
  createWorkspace,
  ownerMessagesOf,
  referenceInspect,
  removeWorkspace,
  runCheck,
  runUpdate,
  OWNER,
  type Sample,
  type Workspace,
} from "./owner-quote-test-fixture.ts";

let ws: Workspace | undefined;

beforeAll(() => {
  ws = createWorkspace();
});

afterAll(() => {
  removeWorkspace(ws);
});

function workspace(): Workspace {
  if (ws === undefined) throw new Error("夹具没建好");
  return ws;
}

function hanCount(text: string): number {
  return text.match(/\p{Script=Han}/gu)?.length ?? 0;
}

function wordCount(text: string): number {
  return text.match(/[A-Za-z0-9]+/gu)?.length ?? 0;
}

it("criterion 1: 夹具自检——两份对话里挑出的交办人原话正好是造的那 5 句（系统提醒、工具结果、AI 回话都不算）", () => {
  expect(ownerMessagesOf(workspace())).toEqual([OWNER.zhCard, OWNER.zhReport, OWNER.enDeploy, OWNER.zhMoney, OWNER.enExport]);
});

it("criterion 1: 夹具自检——正例各夹 ≥20 个汉字（英文 ≥10 个词）的原话，负例不夹；参考比对判正例查到、负例查不到", () => {
  expect(POSITIVES.length).toBeGreaterThanOrEqual(5);
  expect(NEGATIVES.length).toBeGreaterThanOrEqual(5);
  const owner = ownerMessagesOf(workspace());
  const rows = [...POSITIVES, ...NEGATIVES].map((s: Sample) => ({
    label: s.label,
    excerptOk:
      s.ownerExcerpt === null ||
      (s.text.includes(s.ownerExcerpt) &&
        owner.some((m) => m.includes(s.ownerExcerpt ?? "\u0000")) &&
        (hanCount(s.ownerExcerpt) >= 20 || (hanCount(s.ownerExcerpt) === 0 && wordCount(s.ownerExcerpt) >= 10))),
    referenceMatched: referenceInspect(workspace(), s.text).matched,
  }));
  expect(rows).toEqual([
    ...POSITIVES.map((s) => ({ label: s.label, excerptOk: true, referenceMatched: true })),
    ...NEGATIVES.map((s) => ({ label: s.label, excerptOk: true, referenceMatched: false })),
  ]);
  const languages = (list: readonly Sample[]): string[] => [...new Set(list.map((s) => (hanCount(s.text) > 0 ? "zh" : "en")))].sort();
  expect({ positives: languages(POSITIVES), negatives: languages(NEGATIVES) }).toEqual({ positives: ["en", "zh"], negatives: ["en", "zh"] });
});

it("criterion 1: update 用 Claude Code 和 agy 两份夹具对话建库：退出码 0，输出一行 JSON，files 为 2", async () => {
  const out = await runUpdate(workspace());
  expect(out.files).toBe(2);
  expect(out.bytesRead).toBeGreaterThan(0);
});

it.each(POSITIVES)("criterion 1: 夹带交办人原话的文字 check 查到（退出码 1，matched true）：$label", async (sample) => {
  const result = await runCheck(workspace(), sample.text);
  expect({ exitCode: result.exitCode, matched: result.output.matched }).toEqual({ exitCode: 1, matched: true });
  expect(result.output.mode).not.toBeNull();
});

it.each(NEGATIVES)("criterion 1: 不夹交办人原话的文字 check 查不到（退出码 0，matched false，mode null）：$label", async (sample) => {
  const result = await runCheck(workspace(), sample.text);
  expect({ exitCode: result.exitCode, matched: result.output.matched, mode: result.output.mode }).toEqual({
    exitCode: 0,
    matched: false,
    mode: null,
  });
});

it.each(POSITIVES)("criterion 1: 判法跟 #318 的原话比对一致——查到时 mode 和 scoreUnits 跟参考比对相同：$label", async (sample) => {
  const expected = referenceInspect(workspace(), sample.text);
  const expectedScore = expected.mode === "unstripped" ? expected.unstrippedScoreUnits : expected.proseScoreUnits;
  const result = await runCheck(workspace(), sample.text);
  expect({ mode: result.output.mode, scoreUnits: result.output.scoreUnits }).toEqual({ mode: expected.mode, scoreUnits: expectedScore });
});
