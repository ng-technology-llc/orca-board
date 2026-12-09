import { noDirectJsonParseRule } from "./no-direct-json-parse.ts";
import { createRuleTester } from "../../testing/fixtures/rule-tester.ts";

const ruleTester = createRuleTester();

ruleTester.run("no-direct-json-parse", noDirectJsonParseRule, {
  valid: [
    'import { parseJson } from "@orca-board/contract"; parseJson(raw, Schema);',
    "JSON.stringify(value);",
    "customParser.parse(raw);",
    "const { stringify } = JSON;",
  ],
  invalid: [
    {
      code: "const data = JSON.parse(raw);",
      errors: [{ messageId: "noDirectJsonParse" }],
    },
    {
      code: 'const data = JSON["parse"](raw);',
      errors: [{ messageId: "noDirectJsonParse" }],
    },
    {
      code: "const data = JSON[`parse`](raw);",
      errors: [{ messageId: "noDirectJsonParse" }],
    },
    {
      code: "const data = globalThis.JSON.parse(raw);",
      errors: [{ messageId: "noDirectJsonParse" }],
    },
    {
      code: "const data = window.JSON.parse(raw);",
      errors: [{ messageId: "noDirectJsonParse" }],
    },
    {
      code: "const fn = JSON.parse;",
      errors: [{ messageId: "noDirectJsonParse" }],
    },
    {
      code: "const { parse } = JSON;",
      errors: [{ messageId: "noDirectJsonParse" }],
    },
    {
      code: "const { parse: parseRaw } = globalThis.JSON;",
      errors: [{ messageId: "noDirectJsonParse" }],
    },
  ],
});
