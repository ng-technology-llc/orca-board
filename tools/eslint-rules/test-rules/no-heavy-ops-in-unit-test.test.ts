import { noHeavyOpsInUnitTestRule } from "./no-heavy-ops-in-unit-test.ts";
import { createRuleTester } from "../../testing/fixtures/rule-tester.ts";

const ruleTester = createRuleTester();

ruleTester.run("no-heavy-ops-in-unit-test", noHeavyOpsInUnitTestRule, {
  valid: [
    'import { readFile } from "node:fs/promises";',
    'import { join } from "node:path";',
    'import { expect, it } from "vitest";',
    'import { parseJson } from "@orca-board/contract";',
    'import { createRuleTester } from "./rule-tester.ts";',
  ],
  invalid: [
    {
      code: 'import { execFile } from "node:child_process";',
      errors: [{ messageId: "noHeavyOpsInUnitTest" }],
    },
    {
      code: 'import { spawn } from "child_process";',
      errors: [{ messageId: "noHeavyOpsInUnitTest" }],
    },
    {
      code: 'import { Worker } from "node:worker_threads";',
      errors: [{ messageId: "noHeavyOpsInUnitTest" }],
    },
    {
      code: 'import { ESLint } from "eslint";',
      errors: [{ messageId: "noHeavyOpsInUnitTest" }],
    },
    {
      code: 'import ts from "typescript";',
      errors: [{ messageId: "noHeavyOpsInUnitTest" }],
    },
    {
      code: 'import { cruise } from "dependency-cruiser";',
      errors: [{ messageId: "noHeavyOpsInUnitTest" }],
    },
    {
      code: 'import extract from "dependency-cruiser/config-utl/extract-depcruise-options";',
      errors: [{ messageId: "noHeavyOpsInUnitTest" }],
    },
    {
      code: 'async function load() { return import("node:child_process"); }',
      errors: [{ messageId: "noHeavyOpsInUnitTest" }],
    },
    {
      code: 'const cp = require("child_process");',
      errors: [{ messageId: "noHeavyOpsInUnitTest" }],
    },
  ],
});
