import { z } from "zod";

export const CONTRACT_VERSION_HEADER = "x-orca-contract-version";
export const AUTHORIZATION_HEADER = "authorization";

const MACHINE_CODE_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/u;
const SCOPED_ID_PATTERN =
  /^[a-z][a-z0-9_-]{0,31}:[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const GITHUB_PROJECT_ID_PATTERN =
  /^gh:[a-z0-9](?:[a-z0-9-]{0,38})\/[a-z0-9][a-z0-9._-]{0,99}$/u;
const LOCAL_PROJECT_ID_PATTERN =
  /^local:[a-z][a-z0-9_-]{0,31}:[a-z0-9][a-z0-9_-]{0,63}$/u;
const ONE_TIME_CODE_PATTERN = /^[A-Za-z0-9_-]+$/u;
const BEARER_TOKEN_PATTERN = /^[A-Za-z0-9._~+/-]+$/u;

export const MachineCodeSchema = z
  .string()
  .min(1)
  .max(32)
  .regex(MACHINE_CODE_PATTERN, "machineCode must be a lowercase code like m1");
export type MachineCode = z.infer<typeof MachineCodeSchema>;

function createScopedIdSchema(kind: string): z.ZodString {
  return z
    .string()
    .min(3)
    .max(161)
    .regex(
      SCOPED_ID_PATTERN,
      `${kind} must be machine-scoped like m1:<localId>`,
    );
}

export const AgentIdSchema = createScopedIdSchema("agentId");
export type AgentId = z.infer<typeof AgentIdSchema>;

export const TerminalIdSchema = createScopedIdSchema("terminalId");
export type TerminalId = z.infer<typeof TerminalIdSchema>;

export const GitHubProjectIdSchema = z
  .string()
  .min(6)
  .max(143)
  .regex(
    GITHUB_PROJECT_ID_PATTERN,
    "github_repo projectId must be canonical lowercase gh:<owner>/<repo>",
  )
  .refine(
    (id) => !id.endsWith(".git") && !id.includes(".."),
    "github_repo projectId must not end with .git or contain '..'",
  );
export type GitHubProjectId = z.infer<typeof GitHubProjectIdSchema>;

export const LocalProjectIdSchema = z
  .string()
  .min(9)
  .max(103)
  .regex(
    LOCAL_PROJECT_ID_PATTERN,
    "local projectId must be opaque local:<machineCode>:<key> (never a local filesystem path)",
  );
export type LocalProjectId = z.infer<typeof LocalProjectIdSchema>;

export const ProjectIdSchema = z.union([
  GitHubProjectIdSchema,
  LocalProjectIdSchema,
]);
export type ProjectId = z.infer<typeof ProjectIdSchema>;

export const WorkGroupIdSchema = createScopedIdSchema("workGroupId");
export type WorkGroupId = z.infer<typeof WorkGroupIdSchema>;

export function extractMachineCode(scopedId: string): string {
  const colonIdx = scopedId.indexOf(":");
  if (colonIdx <= 0) {
    return "";
  }
  return scopedId.slice(0, colonIdx);
}

export function isScopedToMachine(
  scopedId: string,
  machineCode: string,
): boolean {
  return extractMachineCode(scopedId) === machineCode;
}

export function extractLocalProjectMachineCode(
  projectId: string,
): string | null {
  if (!projectId.startsWith("local:")) {
    return null;
  }
  const rest = projectId.slice("local:".length);
  const colonIdx = rest.indexOf(":");
  if (colonIdx <= 0) {
    return null;
  }
  return rest.slice(0, colonIdx);
}

export function isProjectCompatibleWithMachine(
  projectId: string,
  machineCode: string,
): boolean {
  const localMachine = extractLocalProjectMachineCode(projectId);
  return localMachine === null || localMachine === machineCode;
}

export const IsoTimestampSchema = z.iso.datetime({ offset: true });
export type IsoTimestamp = z.infer<typeof IsoTimestampSchema>;

export const EventSeqSchema = z.number().int().nonnegative();
export type EventSeq = z.infer<typeof EventSeqSchema>;

export const PositiveEventSeqSchema = z.number().int().min(1);
export type PositiveEventSeq = z.infer<typeof PositiveEventSeqSchema>;

export const OneTimeCodeSchema = z
  .string()
  .min(16)
  .max(256)
  .regex(
    ONE_TIME_CODE_PATTERN,
    "one-time code must be URL-safe alphanumeric characters",
  );
export type OneTimeCode = z.infer<typeof OneTimeCodeSchema>;

export const BearerTokenSchema = z
  .string()
  .min(32)
  .max(512)
  .regex(
    BEARER_TOKEN_PATTERN,
    "bearer token must contain only valid token characters",
  );
export type BearerToken = z.infer<typeof BearerTokenSchema>;
