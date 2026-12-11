import { describe, expect, it } from "vitest";

// #515 验收测试：formatQuotedMessage 的发送格式（验收标准第 1 条）。
// 小单只规定「composer/ 下新文件里导出」，没定文件名，所以按导出名在本目录里找。

interface Quote {
  readonly text: string;
  readonly fromCode: boolean;
}

const composerModules = import.meta.glob<Record<string, unknown>>(
  ["./*.ts", "./*.tsx", "!./*.test.ts", "!./*.test.tsx"],
  { eager: true },
);

function format(quotes: readonly Quote[], text: string): string {
  const owners = Object.entries(composerModules).filter(
    ([, mod]) => typeof mod["formatQuotedMessage"] === "function",
  );
  const found = owners[0];
  if (found === undefined) {
    throw new Error("apps/board/src/conversation/composer/ 下没有文件导出 formatQuotedMessage");
  }
  const fn = found[1]["formatQuotedMessage"];
  if (typeof fn !== "function") throw new Error("formatQuotedMessage 不是函数");
  const result: unknown = Reflect.apply(fn, undefined, [quotes, text]);
  if (typeof result !== "string") throw new Error("formatQuotedMessage 没返回字符串");
  return result;
}

const plain = (text: string): Quote => ({ text, fromCode: false });
const code = (text: string): Quote => ({ text, fromCode: true });

describe("验收 1：formatQuotedMessage 的格式", () => {
  it("验收1-每行前加「> 」，只发引用时末尾不留空行", () => {
    expect(format([plain("第一行\n第二行")], "")).toBe("> 第一行\n> 第二行");
  });

  it("验收1-段内空行写成单独的「>」", () => {
    expect(format([plain("a\n\nb")], "")).toBe("> a\n>\n> b");
  });

  it("验收1-\\r\\n 统一成 \\n", () => {
    expect(format([plain("a\r\nb\r\n\r\nc")], "")).toBe("> a\n> b\n>\n> c");
  });

  it("验收1-每段首尾的空白行去掉", () => {
    expect(format([plain("\n  \nhello\nworld\n\t\n\n")], "")).toBe("> hello\n> world");
  });

  it("验收1-代码段包成「> ```」围栏，缩进原样保留", () => {
    expect(format([code("function f() {\n  return 1;\n}")], "")).toBe(
      "> ```\n> function f() {\n>   return 1;\n> }\n> ```",
    );
  });

  it("验收1-代码段去首尾空白行时不吃掉首行缩进", () => {
    expect(format([code("\n    indented\n  less\n")], "")).toBe(
      "> ```\n>     indented\n>   less\n> ```",
    );
  });

  it("验收1-代码段原文带 ``` 时围栏比最长连续反引号多一个", () => {
    expect(format([code("```ts\nconst a = 1;\n```")], "")).toBe(
      "> ````\n> ```ts\n> const a = 1;\n> ```\n> ````",
    );
    expect(format([code("x ````` y")], "")).toBe("> ``````\n> x ````` y\n> ``````");
  });

  it("验收1-代码段原文没有 ``` 时围栏用三个反引号", () => {
    expect(format([code("use `a` here")], "")).toBe("> ```\n> use `a` here\n> ```");
  });

  it("验收1-多段之间空一行（不带「>」）", () => {
    expect(format([plain("a"), code("x"), plain("b\nc")], "")).toBe(
      "> a\n\n> ```\n> x\n> ```\n\n> b\n> c",
    );
  });

  it("验收1-有补的话：最后一段后空一行再接补的话，补的话原样", () => {
    expect(format([plain("a")], "补充说明\n第二行  ")).toBe("> a\n\n补充说明\n第二行  ");
    expect(format([plain("a"), plain("b")], "\n  hi")).toBe("> a\n\n> b\n\n\n  hi");
  });

  it("验收1-没有引用时返回值跟补的话完全一样", () => {
    for (const text of ["", "x", "  hello\r\n", "> 已经是引用\n\n"]) {
      expect(format([], text)).toBe(text);
    }
  });
});
