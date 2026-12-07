import { describe, expect, it } from "vitest";
import {
  CapabilityNameSchema,
  ISOLATION_CHECK_NAMES,
  IsolationCheckItemSchema,
  IsolationStatusOutputSchema,
  RunIsolationCheckInputSchema,
} from "./index.ts";

describe("AI account isolation contract schemas", () => {
  it("ensures every isolation check name is a valid CapabilityName", () => {
    expect(ISOLATION_CHECK_NAMES.length).toBeGreaterThanOrEqual(12);
    for (const name of ISOLATION_CHECK_NAMES) {
      expect(CapabilityNameSchema.safeParse(name).success).toBe(true);
    }
  });

  it("enforces bannerRed and state consistency on IsolationStatusOutputSchema", () => {
    const base = {
      serverTime: "2026-12-07T15:30:00.000Z",
      machineCode: "m2",
      machineLabel: "orca-ai",
      checkedAt: "2026-12-07T15:30:00.000Z",
      failedCheckName: null,
      checks: [{ name: "owner_loopback_port_blocked", status: "pass", code: "econnrefused" }],
    } as const;

    expect(
      IsolationStatusOutputSchema.safeParse({
        ...base, state: "isolated", aiAccountInstalled: true, selfCheckPassed: true, bannerRed: false,
      }).success,
    ).toBe(true);
    expect(
      IsolationStatusOutputSchema.safeParse({
        ...base, state: "isolated", aiAccountInstalled: true, selfCheckPassed: true, bannerRed: true,
      }).success,
    ).toBe(false);
    expect(
      IsolationStatusOutputSchema.safeParse({
        ...base, state: "unisolated_check_failed", aiAccountInstalled: true, selfCheckPassed: false, bannerRed: false,
        failedCheckName: "owner_loopback_port_blocked",
      }).success,
    ).toBe(false);
    expect(
      IsolationStatusOutputSchema.safeParse({
        ...base, state: "unisolated_not_configured", aiAccountInstalled: false, selfCheckPassed: false, bannerRed: true,
        machineCode: null, machineLabel: null, checks: [],
      }).success,
    ).toBe(true);
  });

  it("rejects raw host paths or whitespace in check reason codes", () => {
    expect(
      IsolationCheckItemSchema.safeParse({
        name: "owner_home_inaccessible", status: "fail", code: "/home/alice/.ssh",
      }).success,
    ).toBe(false);
    expect(RunIsolationCheckInputSchema.safeParse({ machineCode: "m2" }).success).toBe(true);
    expect(RunIsolationCheckInputSchema.safeParse({}).success).toBe(true);
  });
});
