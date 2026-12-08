import { z } from "zod";
import { IsoTimestampSchema, MachineCodeSchema } from "./identifiers.ts";

export const ISOLATION_STATES = [
  "isolated",
  "no_ai_account",
  "self_check_failed",
] as const;
export const IsolationStateSchema = z.enum(ISOLATION_STATES);
export type IsolationState = z.infer<typeof IsolationStateSchema>;

export const ISOLATION_CHECK_CODES = [
  "owner_home_access",
  "owner_credentials_access",
  "owner_herdr_access",
  "owner_ssh_agent_access",
  "owner_process_env_access",
  "sudo_escalation_possible",
  "loopback_firewall_bypass",
  "lan_firewall_bypass",
  "abstract_unix_socket_exposed",
  "ai_account_write_credentials",
  "linger_disabled",
  "self_check_probe_failed",
] as const;
export const IsolationCheckCodeSchema = z.enum(ISOLATION_CHECK_CODES);
export type IsolationCheckCode = z.infer<typeof IsolationCheckCodeSchema>;

export const ISOLATION_CREDENTIAL_SOURCES = [
  "gh_auth",
  "git_credentials",
  "ssh_key_file",
  "ssh_agent_key",
] as const;
export const IsolationCredentialSourceSchema = z.enum(
  ISOLATION_CREDENTIAL_SOURCES,
);
export type IsolationCredentialSource = z.infer<
  typeof IsolationCredentialSourceSchema
>;

export const ISOLATION_NETWORK_FAMILIES = ["ipv4", "ipv6", "both"] as const;
export const IsolationNetworkFamilySchema = z.enum(ISOLATION_NETWORK_FAMILIES);
export type IsolationNetworkFamily = z.infer<
  typeof IsolationNetworkFamilySchema
>;

/**
 * Strictly typed non-sensitive parameters for isolation self-check failures.
 * Free-form text, file paths, hostnames, env values, and tokens are rejected
 * at the contract boundary (ADR 0012 & ADR 0018).
 */
export const IsolationCheckParamsSchema = z.strictObject({
  port: z.number().int().min(1).max(65535).optional(),
  socketCount: z.number().int().min(1).max(1000).optional(),
  credentialSource: IsolationCredentialSourceSchema.optional(),
  networkFamily: IsolationNetworkFamilySchema.optional(),
});
export type IsolationCheckParams = z.infer<typeof IsolationCheckParamsSchema>;

/**
 * Single failed isolation self-check item exposed to the owner board.
 * Strictly restricted to controlled `checkCode` enums and structured
 * non-sensitive parameters; human-readable copy is rendered solely by i18n.
 */
export const IsolationCheckFailureSchema = z.strictObject({
  checkCode: IsolationCheckCodeSchema,
  params: IsolationCheckParamsSchema.optional(),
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
