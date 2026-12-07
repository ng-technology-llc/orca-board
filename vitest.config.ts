import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    retry: 0,
    allowOnly: false,
    include: [
      "apps/**/*.test.{ts,tsx}",
      "packages/**/*.test.{ts,tsx}",
      "tools/**/*.test.ts",
    ],
    coverage: {
      provider: "v8",
      include: [
        "apps/*/src/**/*.{ts,tsx}",
        "packages/*/src/**/*.{ts,tsx}",
        "tools/**/*.ts",
      ],
      exclude: ["**/*.test.{ts,tsx}", "tools/eslint-rules/rule-tester.ts"],
      reporter: ["text", "json-summary"],
    },
  },
});
