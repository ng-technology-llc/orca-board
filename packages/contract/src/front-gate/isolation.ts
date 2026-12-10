import { z } from "zod";
import { IsoTimestampSchema, MachineCodeSchema } from "../shared/identifiers.ts";
import { defineProcedure } from "../api-definition/procedure.ts";
import { MACHINE_UNREACHABLE_ERROR } from "../conversation/conversation-errors.ts";
import { CapabilityNameSchema } from "../shared/collaboration-identifiers.ts";

export const ROLE_ISOLATION_MODES = [
  "ai_account",
  "owner_account_degraded",
] as const;
export const RoleIsolationModeSchema = z.enum(ROLE_ISOLATION_MODES);
export type RoleIsolationMode = z.infer<typeof RoleIsolationModeSchema>;

export const MACHINE_ACCOUNT_KINDS = ["ai_account", "owner_account"] as const;
export const MachineAccountKindSchema = z.enum(MACHINE_ACCOUNT_KINDS);
export type MachineAccountKind = z.infer<typeof MachineAccountKindSchema>;

export const ISOLATION_CHECK_NAMES = [
  "owner_home_inaccessible",
  "owner_github_credentials_inaccessible",
  "owner_private_words_inaccessible",
  "owner_herdr_socket_inaccessible",
  "owner_ssh_agent_inaccessible",
  "backend_proc_env_inaccessible",
  "sudo_denied",
  "owner_loopback_port_blocked",
  "lan_and_private_network_blocked",
  "abstract_unix_sockets_safe",
  "public_tmp_hygiene",
  "ai_account_no_write_credentials",
  "linger_active",
] as const;
export const IsolationCheckNameSchema = z.enum(ISOLATION_CHECK_NAMES);
export type IsolationCheckName = z.infer<typeof IsolationCheckNameSchema>;

export const ISOLATION_CHECK_OUTCOMES = ["pass", "fail", "warn"] as const;
export const IsolationCheckOutcomeSchema = z.enum(ISOLATION_CHECK_OUTCOMES);
export type IsolationCheckOutcome = z.infer<typeof IsolationCheckOutcomeSchema>;

export const ISOLATION_STATUS_STATES = [
  "isolated",
  "unisolated_not_configured",
  "unisolated_check_failed",
  "unchecked",
] as const;
export const IsolationStatusStateSchema = z.enum(ISOLATION_STATUS_STATES);
export type IsolationStatusState = z.infer<typeof IsolationStatusStateSchema>;

const SAFE_REASON_CODE_PATTERN = /^[a-z0-9][a-z0-9_.:-]{0,79}$/u;

export const IsolationCheckItemSchema = z.strictObject({
  name: IsolationCheckNameSchema,
  status: IsolationCheckOutcomeSchema,
  code: z
    .string()
    .min(1)
    .max(80)
    .regex(SAFE_REASON_CODE_PATTERN, "code must be a sanitized machine-readable identifier"),
});
export type IsolationCheckItem = z.infer<typeof IsolationCheckItemSchema>;

export const IsolationStatusOutputSchema = z
  .strictObject({
    serverTime: IsoTimestampSchema,
    state: IsolationStatusStateSchema,
    aiAccountInstalled: z.boolean(),
    selfCheckPassed: z.boolean(),
    bannerRed: z.boolean(),
    machineCode: MachineCodeSchema.nullable(),
    machineLabel: z.string().min(1).max(120).nullable(),
    checkedAt: IsoTimestampSchema.nullable(),
    failedCheckName: CapabilityNameSchema.nullable(),
    checks: z.array(IsolationCheckItemSchema).max(32),
  })
  .superRefine((status, ctx) => {
    if (status.state === "isolated" && (!status.aiAccountInstalled || !status.selfCheckPassed || status.bannerRed)) {
      ctx.addIssue({
        code: "custom",
        path: ["state"],
        message: "isolated state requires aiAccountInstalled=true, selfCheckPassed=true, and bannerRed=false",
      });
    }
    if (status.state === "unisolated_check_failed" && (!status.bannerRed || status.selfCheckPassed)) {
      ctx.addIssue({
        code: "custom",
        path: ["bannerRed"],
        message: "unisolated_check_failed requires bannerRed=true and selfCheckPassed=false",
      });
    }
    if (status.state === "unisolated_not_configured" && !status.bannerRed) {
      ctx.addIssue({
        code: "custom",
        path: ["bannerRed"],
        message: "unisolated_not_configured requires bannerRed=true",
      });
    }
  });
export type IsolationStatusOutput = z.infer<typeof IsolationStatusOutputSchema>;

export const RunIsolationCheckInputSchema = z.strictObject({
  machineCode: MachineCodeSchema.optional(),
});
export type RunIsolationCheckInput = z.infer<typeof RunIsolationCheckInputSchema>;

const OWNER_ONLY_ACCESS = {
  auth: "bearer",
  allowedIdentities: ["owner"],
} as const;

export const getIsolationStatusProcedure = defineProcedure({
  method: "GET",
  path: "/isolation/status",
  summary: "Read current AI account isolation self-check status",
  description:
    "Owner-only endpoint returning the latest AI account isolation state, individual sanitized check outcomes, and whether the board must show a red unisolated warning banner (ADR 0018).",
  tags: ["front-gate"],
  access: OWNER_ONLY_ACCESS,
  cli: { exposeToAiCli: false },
}).output(IsolationStatusOutputSchema);

export const runIsolationCheckProcedure = defineProcedure({
  method: "POST",
  path: "/isolation/check",
  summary: "Run live AI account isolation self-check",
  description:
    "Owner-only endpoint that runs all ADR 0018 AI account isolation probes (filesystem, credentials, sockets, loopback port, private network, abstract Unix sockets, public /tmp hygiene, ssh-agent, sudo, and linger) and returns the updated status.",
  tags: ["front-gate"],
  access: OWNER_ONLY_ACCESS,
  cli: { exposeToAiCli: false },
})
  .errors(MACHINE_UNREACHABLE_ERROR)
  .input(RunIsolationCheckInputSchema)
  .output(IsolationStatusOutputSchema);
