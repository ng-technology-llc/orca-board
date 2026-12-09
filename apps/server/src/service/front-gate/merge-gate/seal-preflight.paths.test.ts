import { expect, it } from "vitest";
import { ConfigValidationError, loadServerConfig } from "../../../adapters/config.ts";
import { preflightSealedTests } from "./seal-preflight.ts";

const VIRTUAL_ENV = { ORCA_HOME: "/virtual/orca-home" };

it.each([
  "./package.json",
  ".github//workflows/ci.yml",
  "apps/../package.json",
  "/etc/passwd",
  "",
  "apps\\server\\src\\demo\\widget.acceptance.test.ts",
])("rejects normalized or traversal protected path %s", (badPath) => {
  expect(
    preflightSealedTests({
      testPaths: [badPath],
      allowedPaths: ["apps/server/src/demo/widget.ts"],
      maxFiles: 3,
    }),
  ).toMatchObject({ ok: false, code: "protected_path" });
});

it("deduplicates equivalent normalized paths before enforcing maxFiles", () => {
  expect(
    preflightSealedTests({
      testPaths: ["./apps/server/src/demo/widget.test.ts"],
      allowedPaths: [
        "apps\\server\\src\\demo\\widget.test.ts",
        "apps/server/src/demo/widget.ts",
        "apps/server/src/demo/widget-helper.ts",
      ],
      maxFiles: 3,
    }),
  ).toMatchObject({ ok: true });
});

it.each([
  "[hub]\nmerge_gate_required_checks = []\n",
  '[hub]\nmerge_gate_required_checks = [{ name = "guard" }]\n',
  '[hub]\nmerge_gate_required_checks = [{ name = " ", event = "pull_request" }]\n',
  '[hub]\nmerge_gate_required_checks = [{ name = "guard", event = "pull_request_target", extra = 1 }]\n',
])("rejects invalid hub.merge_gate_required_checks override in config", (badToml) => {
  expect(() =>
    loadServerConfig({ env: VIRTUAL_ENV, readFileText: () => badToml }),
  ).toThrow(ConfigValidationError);
});
