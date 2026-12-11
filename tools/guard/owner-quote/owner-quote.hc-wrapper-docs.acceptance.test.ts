// #473 验收预写（#392 乙）：第 8 条「docs/push-guard.md 讲原话库的那节写明 hc 外壳的消息不收」。
//
// 「讲原话库的那节」：标题行以 `## ` 开头、含「原话库」的那一节，到下一个 `## ` 标题为止。
// 「写明 hc 外壳的消息不收」：这一节里有一句话（按句号、分号、换行切）同时
//   - 提到 hc 外壳：`<hc`、`</hc>`、「hc 外壳」「hc 发信」之一；
//   - 说不收：不收、不进、不算、不计入、跳过、剔除、排除、丢弃、略过、忽略之一。
// 现有那句「认记号时先去掉开头的这类标记」讲的是角色记号怎么认，不算（不含上面的「不收」说法）。
// 具体措辞、放在哪一条由工人定；第二个用例是判法自检，列出几种应认和不该认的写法。
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, it } from "vitest";

const DOC = resolve(import.meta.dirname, "../../../docs/push-guard.md");

const HC_RE = /<hc\b|<\/hc>|hc\s*外壳|hc\s*发信/iu;
const NOT_COLLECTED_RE = /不(?:收|进|算|计入|会进|会收|再收)|跳过|剔除|排除|丢弃|略过|忽略/u;

/** 标题行以 `## ` 开头、含「原话库」的那一节（不含标题行）；找不到返回 null。 */
function ownerQuoteSection(markdown: string): string | null {
  const lines = markdown.split("\n");
  const start = lines.findIndex((line) => line.startsWith("## ") && line.includes("原话库"));
  if (start === -1) return null;
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith("## "));
  return (end === -1 ? rest : rest.slice(0, end)).join("\n");
}

/** 这一节里同时提到 hc 外壳和「不收」的句子。 */
function hcNotCollectedSentences(section: string): string[] {
  return section
    .split(/[。；;\n]/u)
    .map((s) => s.trim())
    .filter((s) => HC_RE.test(s) && NOT_COLLECTED_RE.test(s));
}

it("第 8 条：docs/push-guard.md 讲原话库的那节写明 hc 外壳转来的消息不收进原话库", () => {
  const section = ownerQuoteSection(readFileSync(DOC, "utf8"));
  expect(section, "找不到标题含「原话库」的那一节").not.toBeNull();
  expect(hcNotCollectedSentences(section ?? ""), "这一节里没有一句同时提到 hc 外壳和「不收」").not.toEqual([]);
});

it("第 8 条：判法自检——几种合理写法都认；现有那句只讲角色记号怎么认的不算", () => {
  const accepted = [
    "- **hc 外壳转来的消息**：交办人消息里成对的 `<hc …>…</hc>` 外壳整段不收进原话库，外壳之外交办人自己打的字照收。",
    "别的终端经 herdr-core 转来、带 hc 外壳的消息不进原话库。",
    "成对的 `<hc from=…>` 发信外壳整段跳过；只有开头标记、没有 `</hc>` 的照旧整条收。",
  ];
  const rejected = [
    "- **角色对话记号**：对话中第一条交办人消息去掉开头空白后以 `[orca-board:role]` 开头（后面可跟一个空格和说明），整份对话（含后续追加消息）都会跳过、不进原话库。第一条消息外层若包着 herdr-core 的 `<hc …>` 发信标记，认记号时先去掉开头的这类标记，发信标记不影响认记号。",
  ];
  expect({
    accepted: accepted.map((text) => hcNotCollectedSentences(text).length > 0),
    rejected: rejected.map((text) => hcNotCollectedSentences(text).length > 0),
  }).toEqual({ accepted: accepted.map(() => true), rejected: rejected.map(() => false) });
});
