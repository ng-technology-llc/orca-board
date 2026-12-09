import { noTestRetryRule } from "./no-test-retry.ts";
import { createRuleTester } from "../../testing/fixtures/rule-tester.ts";

const ruleTester = createRuleTester();

ruleTester.run("no-test-retry", noTestRetryRule, {
  valid: [
    'it("works", () => { expect(1).toBe(1); });',
    'it("explicit zero", { retry: 0 }, () => { expect(1).toBe(1); });',
    'describe("suite", { timeout: 5000 }, () => {});',
    {
      filename: "vitest.config.ts",
      code: "export default defineConfig({ test: { retry: 0 } });",
    },
    {
      filename: "vitest.config.ts",
      code: 'export default defineConfig({ test: { retry: 0, projects: [{ extends: true, test: { name: "unit", retry: 0 } }] } });',
    },
  ],
  invalid: [
    {
      code: 'it("flaky", { retry: 2 }, () => { expect(1).toBe(1); });',
      errors: [{ messageId: "noTestRetry" }],
    },
    {
      code: 'test("flaky", { retry: { count: 3 } }, () => { expect(1).toBe(1); });',
      errors: [{ messageId: "noTestRetry" }],
    },
    {
      code: 'describe("suite", { retry: 1 }, () => {});',
      errors: [{ messageId: "noTestRetry" }],
    },
    {
      code: 'it.concurrent("flaky", { retry: 2 }, () => {});',
      errors: [{ messageId: "noTestRetry" }],
    },
    {
      code: "vi.setConfig({ retry: 2 });",
      errors: [{ messageId: "noTestRetry" }],
    },
    {
      filename: "vitest.config.ts",
      code: "export default defineConfig({ test: { retry: 2 } });",
      errors: [{ messageId: "noTestRetry" }],
    },
    {
      filename: "vitest.config.ts",
      code: "export default defineConfig({ test: { retry: retries } });",
      errors: [{ messageId: "noTestRetry" }],
    },
    {
      filename: "vitest.config.ts",
      code: 'export default defineConfig({ test: { retry: 0, projects: [{ extends: true, test: { name: "e2e", retry: 2 } }] } });',
      errors: [{ messageId: "noTestRetry" }],
    },
  ],
});
