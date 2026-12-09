import { describe, expect, it } from "vitest";
import {
  ListQuotaOutputSchema,
  ProviderQuotaPoolSchema,
  RoleIdentitySchema,
  RoleInstanceSchema,
  SpawnRoleInputSchema,
  StopRoleInputSchema,
  WORK_GROUP_ROLE_KINDS,
  deriveLocalProjectId,
  deriveRemoteProjectId,
} from "../index.ts";

const TS = "2026-12-07T09:00:00Z";
const REMOTE_PROJECT =
  deriveRemoteProjectId("https://github.com/ng-technology-llc/orca-board.git") ??
  "";
const LOCAL_PROJECT_M1 = deriveLocalProjectId("m1", "/srv/demo");

const BASE_ROLE_INSTANCE = {
  roleInstanceId: "rol:0194b8c2a1f0",
  agentId: "m2:t-worker-1",
  terminalId: "m2:t-worker-1",
  machineCode: "m2",
  isolationMode: "ai_account" as const,
  projectId: REMOTE_PROJECT,
  role: "worker" as const,
  workGroupId: "m1:wg-109",
  issueNumber: 109,
  provider: "agy" as const,
  configuredModel: "gemini-4-neon",
  verifiedModel: "gemini-4-neon",
  modelVerificationStatus: "matched" as const,
  accountSlot: 13,
  singleProviderFallback: false,
  lifecycleState: "running" as const,
  wakeCount: 1,
  maxWakeCount: 20,
  bypassTurnCount: 0,
  maxBypassTurnCount: 5,
  startedAt: TS,
  stoppedAt: null,
};

const VALID_AGY_ACCOUNT = {
  provider: "agy" as const,
  accountSlot: 13,
  active: true,
  disabled: false,
  quarantined: false,
  blacklistedForFallback: true,
  usageStatus: "limited" as const,
  windows: [
    { pool: "agy_gemini" as const, window: "five_hour" as const, usedPercent: 100, resetsAt: TS },
    { pool: "agy_third_party" as const, window: "five_hour" as const, usedPercent: 10, resetsAt: TS },
  ],
  limitedPools: [
    { pool: "agy_gemini" as const, limitedUntil: TS, reason: "quota_exhausted", firm: true },
  ],
  usableAt: TS,
  usageAgeSeconds: 5,
};

const VALID_QUOTA_OUTPUT = {
  serverTime: TS,
  providers: [
    {
      provider: "claude_code" as const,
      configured: true,
      activeAccountSlot: 2,
      checkedAt: TS,
      probeError: null,
      accounts: [
        {
          provider: "claude_code" as const,
          accountSlot: 2,
          active: true,
          disabled: false,
          quarantined: false,
          blacklistedForFallback: false,
          usageStatus: "ok" as const,
          windows: [
            { pool: "claude_default" as const, window: "five_hour" as const, usedPercent: 34, resetsAt: TS },
            { pool: "claude_default" as const, window: "seven_day" as const, usedPercent: 18, resetsAt: TS },
          ],
          limitedPools: [],
          usableAt: null,
          usageAgeSeconds: 12,
        },
      ],
    },
    {
      provider: "agy" as const,
      configured: true,
      activeAccountSlot: 13,
      checkedAt: TS,
      probeError: null,
      accounts: [VALID_AGY_ACCOUNT],
    },
  ],
};

describe("Segment 7 role lifecycle positive cases", () => {
  it("accepts all extended work-group roles, liaison/worker instances, and spawn/stop inputs", () => {
    for (const role of WORK_GROUP_ROLE_KINDS) {
      expect(
        RoleIdentitySchema.safeParse({
          kind: "role",
          role,
          machineCode: "m2",
          projectId: REMOTE_PROJECT,
          workGroupId: "m1:wg-109",
          issueNumber: 109,
        }).success,
      ).toBe(true);
    }
    expect(RoleInstanceSchema.safeParse(BASE_ROLE_INSTANCE).success).toBe(true);
    expect(
      RoleInstanceSchema.safeParse({
        ...BASE_ROLE_INSTANCE,
        role: "liaison",
        workGroupId: null,
        issueNumber: null,
        verifiedModel: null,
        modelVerificationStatus: "pending",
      }).success,
    ).toBe(true);
    expect(
      SpawnRoleInputSchema.safeParse({
        projectId: REMOTE_PROJECT,
        role: "plan_reviewer",
        workGroupId: "m1:wg-109",
        issueNumber: 109,
        machineCode: "m2",
        handoffReason: "initial",
      }).success,
    ).toBe(true);
    expect(
      StopRoleInputSchema.safeParse({
        roleInstanceId: "rol:0194b8c2a1f0",
        reason: "model_mismatch",
      }).success,
    ).toBe(true);
  });
});

describe("Segment 7 role lifecycle negative cases", () => {
  it("rejects invalid liaison/work-group bindings, machine mismatches, and model verification states", () => {
    const invalidInstances = [
      { ...BASE_ROLE_INSTANCE, role: "liaison" },
      { ...BASE_ROLE_INSTANCE, workGroupId: null },
      { ...BASE_ROLE_INSTANCE, agentId: "m1:t-worker-1" },
      { ...BASE_ROLE_INSTANCE, modelVerificationStatus: "pending", verifiedModel: "gemini-4-neon" },
      { ...BASE_ROLE_INSTANCE, modelVerificationStatus: "mismatched", verifiedModel: null },
    ];
    for (const item of invalidInstances) {
      expect(RoleInstanceSchema.safeParse(item).success).toBe(false);
    }
    expect(
      SpawnRoleInputSchema.safeParse({
        projectId: LOCAL_PROJECT_M1,
        role: "worker",
        workGroupId: "m2:wg-109",
        issueNumber: 109,
        machineCode: "m1",
      }).success,
    ).toBe(false);
  });
});

describe("Segment 7 normalized quota pool schemas", () => {
  it("accepts normalized Claude and agy quota pools with opaque account slots", () => {
    expect(ListQuotaOutputSchema.safeParse(VALID_QUOTA_OUTPUT).success).toBe(true);
  });

  it("rejects raw email leakage, duplicate windows/slots, mismatched providers, and unknown activeAccountSlot", () => {
    const basePool = {
      provider: "agy" as const,
      configured: true,
      activeAccountSlot: 13,
      checkedAt: TS,
      probeError: null,
      accounts: [VALID_AGY_ACCOUNT],
    };
    expect(
      ProviderQuotaPoolSchema.safeParse({
        ...basePool,
        accounts: [{ ...VALID_AGY_ACCOUNT, email: "leaked@example.com" }],
      }).success,
    ).toBe(false);
    expect(
      ProviderQuotaPoolSchema.safeParse({ ...basePool, activeAccountSlot: 99 }).success,
    ).toBe(false);
    expect(
      ProviderQuotaPoolSchema.safeParse({
        ...basePool,
        accounts: [
          {
            ...VALID_AGY_ACCOUNT,
            windows: [
              { pool: "agy_gemini", window: "five_hour", usedPercent: 10, resetsAt: TS },
              { pool: "agy_gemini", window: "five_hour", usedPercent: 20, resetsAt: TS },
            ],
          },
        ],
      }).success,
    ).toBe(false);
    expect(
      ProviderQuotaPoolSchema.safeParse({ ...basePool, provider: "claude_code" }).success,
    ).toBe(false);
  });
});
