import { z } from "zod";
import {
  AgentIdSchema,
  IsoTimestampSchema,
  MachineCodeSchema,
  ProjectIdSchema,
  TerminalIdSchema,
  WorkGroupIdSchema,
  extractLocalProjectMachineCode,
  isProjectCompatibleWithMachine,
  isScopedToMachine,
} from "../shared/identifiers.ts";
import {
  AccountSlotSchema,
  IssueNumberSchema,
  ModelNameSchema,
  RoleInstanceIdSchema,
} from "../shared/collaboration-identifiers.ts";
import { AgentProviderSchema, RoleKindSchema } from "../shared/vocabulary.ts";

export const ROLE_ISOLATION_MODES = [
  "ai_account",
  "owner_account_degraded",
] as const;
export const RoleIsolationModeSchema = z.enum(ROLE_ISOLATION_MODES);
export type RoleIsolationMode = z.infer<typeof RoleIsolationModeSchema>;

export const MACHINE_ACCOUNT_KINDS = ["ai_account", "owner_account"] as const;
export const MachineAccountKindSchema = z.enum(MACHINE_ACCOUNT_KINDS);
export type MachineAccountKind = z.infer<typeof MachineAccountKindSchema>;

export const MODEL_VERIFICATION_STATUSES = [
  "pending",
  "matched",
  "mismatched",
] as const;
export const ModelVerificationStatusSchema = z.enum(MODEL_VERIFICATION_STATUSES);
export type ModelVerificationStatus = z.infer<
  typeof ModelVerificationStatusSchema
>;

export const ROLE_LIFECYCLE_STATES = [
  "starting",
  "running",
  "stopping",
  "stopped",
  "failed",
  "replaced",
] as const;
export const RoleLifecycleStateSchema = z.enum(ROLE_LIFECYCLE_STATES);
export type RoleLifecycleState = z.infer<typeof RoleLifecycleStateSchema>;

export const ROLE_HANDOFF_REASONS = [
  "initial",
  "rework",
  "quota_failover",
  "model_mismatch_retry",
  "stuck_restart",
  "liaison_rotation",
] as const;
export const RoleHandoffReasonSchema = z.enum(ROLE_HANDOFF_REASONS);
export type RoleHandoffReason = z.infer<typeof RoleHandoffReasonSchema>;

export const ROLE_STOP_REASONS = [
  "completed",
  "owner_requested",
  "circuit_breaker",
  "model_mismatch",
  "quota_exhausted",
  "work_group_disbanded",
] as const;
export const RoleStopReasonSchema = z.enum(ROLE_STOP_REASONS);
export type RoleStopReason = z.infer<typeof RoleStopReasonSchema>;

function validateRoleBindingFields(
  value: {
    readonly role: string;
    readonly projectId: string;
    readonly workGroupId: string | null;
    readonly issueNumber: number | null;
    readonly machineCode?: string | undefined;
  },
  ctx: z.RefinementCtx,
): void {
  const isLiaison = value.role === "liaison";
  if (isLiaison && (value.workGroupId !== null || value.issueNumber !== null)) {
    ctx.addIssue({
      code: "custom",
      path: ["workGroupId"],
      message: "liaison role must have workGroupId=null and issueNumber=null",
    });
  }
  if (!isLiaison && (value.workGroupId === null || value.issueNumber === null)) {
    ctx.addIssue({
      code: "custom",
      path: ["workGroupId"],
      message: "work-group roles require non-null workGroupId and issueNumber",
    });
  }
  if (
    value.machineCode !== undefined &&
    !isProjectCompatibleWithMachine(value.projectId, value.machineCode)
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["projectId"],
      message: "local projectId must match machineCode",
    });
  }
  const localMachine = extractLocalProjectMachineCode(value.projectId);
  if (
    localMachine !== null &&
    value.workGroupId !== null &&
    !isScopedToMachine(value.workGroupId, localMachine)
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["workGroupId"],
      message: "workGroupId for a local project must match project machineCode",
    });
  }
}

export const RoleInstanceSchema = z
  .strictObject({
    roleInstanceId: RoleInstanceIdSchema,
    agentId: AgentIdSchema,
    terminalId: TerminalIdSchema,
    machineCode: MachineCodeSchema,
    isolationMode: RoleIsolationModeSchema,
    projectId: ProjectIdSchema,
    role: RoleKindSchema,
    workGroupId: WorkGroupIdSchema.nullable(),
    issueNumber: IssueNumberSchema.nullable(),
    provider: AgentProviderSchema,
    configuredModel: ModelNameSchema,
    verifiedModel: ModelNameSchema.nullable(),
    modelVerificationStatus: ModelVerificationStatusSchema,
    accountSlot: AccountSlotSchema.nullable(),
    singleProviderFallback: z.boolean(),
    lifecycleState: RoleLifecycleStateSchema,
    wakeCount: z.number().int().nonnegative(),
    maxWakeCount: z.number().int().min(1),
    bypassTurnCount: z.number().int().nonnegative(),
    maxBypassTurnCount: z.number().int().min(1),
    startedAt: IsoTimestampSchema,
    stoppedAt: IsoTimestampSchema.nullable(),
  })
  .superRefine((item, ctx) => {
    validateRoleBindingFields(item, ctx);
    if (!isScopedToMachine(item.agentId, item.machineCode)) {
      ctx.addIssue({
        code: "custom",
        path: ["agentId"],
        message: "agentId must match machineCode prefix",
      });
    }
    if (!isScopedToMachine(item.terminalId, item.machineCode)) {
      ctx.addIssue({
        code: "custom",
        path: ["terminalId"],
        message: "terminalId must match machineCode prefix",
      });
    }
    if (item.modelVerificationStatus === "pending" && item.verifiedModel !== null) {
      ctx.addIssue({
        code: "custom",
        path: ["verifiedModel"],
        message: "verifiedModel must be null while modelVerificationStatus is pending",
      });
    }
    if (item.modelVerificationStatus !== "pending" && item.verifiedModel === null) {
      ctx.addIssue({
        code: "custom",
        path: ["verifiedModel"],
        message: "verifiedModel is required once model verification completes",
      });
    }
  });
export type RoleInstance = z.infer<typeof RoleInstanceSchema>;

export const ListRolesInputSchema = z.strictObject({
  projectId: ProjectIdSchema.optional(),
  workGroupId: WorkGroupIdSchema.optional(),
  role: RoleKindSchema.optional(),
  includeStopped: z.boolean().optional(),
});
export type ListRolesInput = z.infer<typeof ListRolesInputSchema>;

export const ListRolesOutputSchema = z.strictObject({
  serverTime: IsoTimestampSchema,
  roles: z.array(RoleInstanceSchema),
});
export type ListRolesOutput = z.infer<typeof ListRolesOutputSchema>;

export const SpawnRoleInputSchema = z
  .strictObject({
    projectId: ProjectIdSchema,
    role: RoleKindSchema,
    workGroupId: WorkGroupIdSchema.nullable(),
    issueNumber: IssueNumberSchema.nullable(),
    machineCode: MachineCodeSchema.optional(),
    allowUnisolatedFallback: z.boolean().optional(),
    handoffReason: RoleHandoffReasonSchema.optional(),
  })
  .superRefine(validateRoleBindingFields);
export type SpawnRoleInput = z.infer<typeof SpawnRoleInputSchema>;

export const SpawnRoleOutputSchema = z.strictObject({
  roleInstance: RoleInstanceSchema,
  slotUsage: z.strictObject({
    active: z.number().int().min(1),
    limit: z.number().int().min(1),
  }),
});
export type SpawnRoleOutput = z.infer<typeof SpawnRoleOutputSchema>;

export const StopRoleInputSchema = z.strictObject({
  roleInstanceId: RoleInstanceIdSchema,
  reason: RoleStopReasonSchema,
});
export type StopRoleInput = z.infer<typeof StopRoleInputSchema>;

export const StopRoleOutputSchema = z.strictObject({
  roleInstanceId: RoleInstanceIdSchema,
  lifecycleState: z.enum(["stopping", "stopped"]),
  releasedSlot: z.boolean(),
  credentialRevoked: z.literal(true),
  stoppedAt: IsoTimestampSchema,
});
export type StopRoleOutput = z.infer<typeof StopRoleOutputSchema>;
