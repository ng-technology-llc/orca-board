import { expect, it } from "vitest";
import {
  CapabilityNameSchema,
  ISOLATION_CHECK_NAMES,
  IsolationChangedEventSchema,
  IsolationCheckItemSchema,
  IsolationStatusOutputSchema,
  RunIsolationCheckInputSchema,
  Segment6BoardEventSchema,
  shouldApplySegment6BoardEvent,
} from "../index.ts";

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

  it("parses isolation_changed SSE events and applies them after initial snapshot", () => {
    const ev = IsolationChangedEventSchema.parse({
      kind: "isolation_changed",
      seq: 3,
      serverTime: "2026-12-07T15:30:00.000Z",
      status: {
        serverTime: "2026-12-07T15:30:00.000Z",
        state: "unisolated_check_failed",
        aiAccountInstalled: true,
        selfCheckPassed: false,
        bannerRed: true,
        machineCode: "m2",
        machineLabel: "orca-ai",
        checkedAt: "2026-12-07T15:30:00.000Z",
        failedCheckName: "network_isolation",
        checks: [{ name: "owner_loopback_port_blocked", status: "fail", code: "reachable" }],
      },
    });
    expect(Segment6BoardEventSchema.parse(ev)).toEqual(ev);
    expect(shouldApplySegment6BoardEvent(ev, 3)).toEqual({ apply: true, nextDurableSeq: 3, resync: false });
    expect(shouldApplySegment6BoardEvent(ev, null)).toEqual({ apply: false, nextDurableSeq: null, resync: true });
  });
