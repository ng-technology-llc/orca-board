import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { scanRepoForOutboundBoundaryViolations } from "./outbound-boundary-guard.ts";

const REPO_ROOT = resolve(import.meta.dirname, "../../../../..");

describe("outbound-boundary-guard real repository check", () => {
  it("reports zero outbound boundary violations across apps/ and packages/", () => {
    const violations = scanRepoForOutboundBoundaryViolations(REPO_ROOT);
    expect(violations).toEqual([]);
  });
});
