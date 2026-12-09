import { noMockOwnModulesRule } from "./no-mock-own-modules.ts";
import { createRuleTester } from "../../testing/fixtures/rule-tester.ts";

const ruleTester = createRuleTester();

ruleTester.run("no-mock-own-modules", noMockOwnModulesRule, {
  valid: [
    'vi.mock("node:fs");',
    'vi.doMock("node:child_process", () => ({ spawn: fakeSpawn }));',
    "const fakeSource = { read: async () => 'ok' }; checkLayout(fakeSource);",
  ],
  invalid: [
    {
      code: 'vi.mock("./parse-json.ts");',
      errors: [{ messageId: "noMockOwnModule" }],
    },
    {
      code: 'vi.doMock("../service/runner.ts", () => ({}));',
      errors: [{ messageId: "noMockOwnModule" }],
    },
    {
      code: 'vi.mock("@orca-board/contract");',
      errors: [{ messageId: "noMockOwnModule" }],
    },
    {
      code: 'vi.mock(import("./local-module.ts"));',
      errors: [{ messageId: "noMockOwnModule" }],
    },
    {
      code: 'vi.unmock("./local-module.ts");',
      errors: [{ messageId: "noMockOwnModule" }],
    },
    {
      code: 'vi.mock("apps/server/src/index.ts");',
      errors: [{ messageId: "noMockOwnModule" }],
    },
    {
      code: 'jest.mock("./helper.ts");',
      errors: [{ messageId: "noMockOwnModule" }],
    },
    {
      code: "const mod = './helper.ts'; vi.mock(mod);",
      errors: [{ messageId: "noDynamicMockTarget" }],
    },
  ],
});
