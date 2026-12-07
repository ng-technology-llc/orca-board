import { z } from "zod";
import { IsoTimestampSchema, MachineCodeSchema } from "./identifiers.ts";

export const ISOLATION_STATES = [
  "isolated",
  "no_ai_account",
  "self_check_failed",
] as const;
export const IsolationStateSchema = z.enum(ISOLATION_STATES);
export type IsolationState = z.infer<typeof IsolationStateSchema>;

const ISOLATION_CHECK_NAME_PATTERN = /^[a-z][a-z0-9_.-]{0,79}$/u;

export const IsolationCheckNameSchema = z
  .string()
  .min(1)
  .max(80)
  .regex(
    ISOLATION_CHECK_NAME_PATTERN,
    "checkName must be a lowercase controlled identifier",
  );
export type IsolationCheckName = z.infer<typeof IsolationCheckNameSchema>;

/**
 * Single failed isolation self-check item exposed to the owner board.
 * Contains controlled check identifiers and short non-sensitive summaries only.
 */
export const IsolationCheckFailureSchema = z.strictObject({
  checkName: IsolationCheckNameSchema,
  summary: z.string().min(1).max(200),
});
export type IsolationCheckFailure = z.infer<typeof IsolationCheckFailureSchema>;

export const MachineIsolationStatusSchema = z
  .strictObject({
    machineCode: MachineCodeSchema,
    machineLabel: z.string().min(1).max(120).nullable(),
    state: IsolationStateSchema,
    checkedAt: IsoTimestampSchema.nullable(),
    failedChecks: z.array(IsolationCheckFailureSchema).max(50),
    dispatchHalted: z.boolean(),
  })
  .superRefine((item, ctx) => {
    if (item.state === "self_check_failed" && item.failedChecks.length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["failedChecks"],
        message: "self_check_failed requires at least one failed check entry",
      });
    }
    if (item.state === "isolated" && item.failedChecks.length > 0) {
      ctx.addIssue({
        code: "custom",
        path: ["failedChecks"],
        message: "isolated machine cannot carry failedChecks",
      });
    }
    if (item.state === "isolated" && item.dispatchHalted) {
      ctx.addIssue({
        code: "custom",
        path: ["dispatchHalted"],
        message: "isolated machine cannot have dispatchHalted=true",
      });
    }
  });
export type MachineIsolationStatus = z.infer<
  typeof MachineIsolationStatusSchema
>;

export function computeOverallIsolationState(
  machines: readonly MachineIsolationStatus[],
): IsolationState {
  if (machines.some((m) => m.state === "self_check_failed")) {
    return "self_check_failed";
  }
  if (
    machines.length === 0 ||
    machines.some((m) => m.state === "no_ai_account")
  ) {
    return "no_ai_account";
  }
  return "isolated";
}

export const GetIsolationStatusOutputSchema = z
  .strictObject({
    serverTime: IsoTimestampSchema,
    overallState: IsolationStateSchema,
    machines: z.array(MachineIsolationStatusSchema).max(100),
  })
  .superRefine((output, ctx) => {
    const expected = computeOverallIsolationState(output.machines);
    if (output.overallState !== expected) {
      ctx.addIssue({
        code: "custom",
        path: ["overallState"],
        message: `overallState must match computed state ${expected}`,
      });
    }
  });
export type GetIsolationStatusOutput = z.infer<
  typeof GetIsolationStatusOutputSchema
>;
