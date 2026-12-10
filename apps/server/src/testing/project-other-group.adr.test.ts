import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { expect, it } from "vitest";

// #434 验收第 8 条（文档这一半）：ADR 0014 里「不在仓库里的文件夹，按『电脑 + 路径』认」那句已改成本单的做法
// （跟着开它的终端 parent 归项目，找不到的归「其他」），写明为什么改（照决定第 74 条），「考虑过的做法」里有这件事。
// `pnpm run check` 里的文档检查（check:adr、check:glossary、check:docs）判单时直接跑，不在这里重复。
// 只读文件，不起进程。

const ADR_DIR = resolve(import.meta.dirname, "../../../../docs/adr");
const OLD_SENTENCE = "没有远端的仓库、不在仓库里的文件夹，按「电脑 + 路径」认";

function readAdr0014(): string {
  const name = readdirSync(ADR_DIR).find((file) => file.startsWith("0014-") && file.endsWith(".md"));
  if (name === undefined) throw new Error("docs/adr 里找不到 0014 开头的 ADR");
  return readFileSync(join(ADR_DIR, name), "utf8");
}

/** 二级标题 `heading` 下面那一节的文字（到下一个二级标题为止）。 */
function section(text: string, heading: string): string {
  const start = text.indexOf(`\n## ${heading}\n`);
  if (start < 0) return "";
  const rest = text.slice(start + heading.length + 5);
  const end = rest.indexOf("\n## ");
  return end < 0 ? rest : rest.slice(0, end);
}

it("#434 验收 8 文档：ADR 0014 里旧的那句已改成「跟着 parent、找不到归其他」，写明为什么改（决定第 74 条），考虑过的做法里有这件事", () => {
  const adr = readAdr0014();
  const body = adr.slice(0, adr.indexOf("\n## 考虑过的做法\n") < 0 ? adr.length : adr.indexOf("\n## 考虑过的做法\n"));
  const considered = section(adr, "考虑过的做法");
  expect({
    旧的那句已不在: !adr.includes(OLD_SENTENCE),
    正文写了跟着开它的终端: /parent|开它的终端/u.test(body),
    正文写了归其他: body.includes("其他"),
    写明为什么改_照决定第74条: adr.includes("第 74 条"),
    考虑过的做法里有这件事: /文件夹|parent|开它的终端|其他/u.test(considered),
  }).toEqual({
    旧的那句已不在: true,
    正文写了跟着开它的终端: true,
    正文写了归其他: true,
    写明为什么改_照决定第74条: true,
    考虑过的做法里有这件事: true,
  });
});
