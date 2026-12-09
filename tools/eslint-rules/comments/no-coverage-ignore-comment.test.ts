import { noCoverageIgnoreCommentRule } from "./no-coverage-ignore-comment.ts";
import { createRuleTester } from "../../testing/fixtures/rule-tester.ts";

const ruleTester = createRuleTester();

ruleTester.run("no-coverage-ignore-comment", noCoverageIgnoreCommentRule, {
  valid: [
    "// 普通业务说明注释\nexport const x = 1;",
    "/* v8 引擎在 Node 26 上运行正常 */\nexport const y = 2;",
    'const text = "v8 ignore next";',
  ],
  invalid: [
    {
      code: "/* v8 ignore if -- @preserve */\nif (cond) { work(); }",
      errors: [{ messageId: "noCoverageIgnore" }],
    },
    {
      code: "// v8 ignore next\nexport const a = 1;",
      errors: [{ messageId: "noCoverageIgnore" }],
    },
    {
      code: "/* v8 ignore start */\nexport const b = 2;\n/* v8 ignore stop */",
      errors: [
        { messageId: "noCoverageIgnore" },
        { messageId: "noCoverageIgnore" },
      ],
    },
    {
      code: "/* istanbul ignore next */\nexport const c = 3;",
      errors: [{ messageId: "noCoverageIgnore" }],
    },
    {
      code: "// c8 ignore next 2\nexport const d = 4;",
      errors: [{ messageId: "noCoverageIgnore" }],
    },
    {
      code: "/* node:coverage disable */\nexport const e = 5;",
      errors: [{ messageId: "noCoverageIgnore" }],
    },
  ],
});
