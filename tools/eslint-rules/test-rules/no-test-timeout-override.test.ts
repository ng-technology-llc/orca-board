import { noTestTimeoutOverrideRule } from "./no-test-timeout-override.ts";
import { createRuleTester } from "../../testing/fixtures/rule-tester.ts";

const ruleTester = createRuleTester();

ruleTester.run("no-test-timeout-override", noTestTimeoutOverrideRule, {
  valid: [
    'it("fast", () => { expect(1).toBe(1); });',
    'it("with retry zero", { retry: 0 }, () => { expect(1).toBe(1); });',
    'describe("suite", () => { beforeEach(() => {}); afterAll(() => {}); });',
    "vi.setConfig({ retry: 0 });",
  ],
  invalid: [
    {
      code: 'it("slow", () => { expect(1).toBe(1); }, 30_000);',
      errors: [{ messageId: "noTestTimeoutOverride" }],
    },
    {
      code: 'it("slow", async () => { expect(1).toBe(1); }, E2E_TIMEOUT_MS);',
      errors: [{ messageId: "noTestTimeoutOverride" }],
    },
    {
      code: 'test("slow", { timeout: 15_000 }, () => { expect(1).toBe(1); });',
      errors: [{ messageId: "noTestTimeoutOverride" }],
    },
    {
      code: 'describe("suite", { timeout: 20_000 }, () => {});',
      errors: [{ messageId: "noTestTimeoutOverride" }],
    },
    {
      code: 'it.concurrent("slow", { timeout: 10_000 }, () => {});',
      errors: [{ messageId: "noTestTimeoutOverride" }],
    },
    {
      code: "beforeAll(async () => {}, 30_000);",
      errors: [{ messageId: "noTestTimeoutOverride" }],
    },
    {
      code: "beforeEach(async () => {}, CUSTOM_TIMEOUT);",
      errors: [{ messageId: "noTestTimeoutOverride" }],
    },
    {
      code: "vi.setConfig({ testTimeout: 30_000 });",
      errors: [{ messageId: "noTestTimeoutOverride" }],
    },
    {
      code: "vitest.setConfig({ hookTimeout: 20_000 });",
      errors: [{ messageId: "noTestTimeoutOverride" }],
    },
  ],
});
