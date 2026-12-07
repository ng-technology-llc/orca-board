import { z } from "zod";

export const CONTRACT_VERSION_HEADER = "x-orca-contract-version";
export const AUTHORIZATION_HEADER = "authorization";

/**
 * Fixed machine code for the local herdr-core host; remote machines are
 * permanently assigned m2, m3, ... in order of (MachineView.id, session).
 */
export const LOCAL_MACHINE_CODE = "m1";

const MACHINE_CODE_PATTERN = /^m[1-9][0-9]{0,5}$/u;
const SCOPED_ID_PATTERN =
  /^m[1-9][0-9]{0,5}:[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/u;
const REMOTE_REPO_PROJECT_ID_PATTERN = /^repo:[0-9a-f]{16,64}$/u;
const LOCAL_PROJECT_ID_PATTERN =
  /^local:m[1-9][0-9]{0,5}:[0-9a-f]{16,64}$/u;
const ONE_TIME_CODE_PATTERN = /^[A-Za-z0-9_-]+$/u;
const BEARER_TOKEN_PATTERN = /^[A-Za-z0-9._~+/-]+$/u;

export const MachineCodeSchema = z
  .string()
  .min(2)
  .max(7)
  .regex(
    MACHINE_CODE_PATTERN,
    "machineCode must be an immutable code like m1, m2 (never a hostname or hc machine name)",
  );
export type MachineCode = z.infer<typeof MachineCodeSchema>;

function createScopedIdSchema(kind: string): z.ZodString {
  return z
    .string()
    .min(4)
    .max(136)
    .regex(
      SCOPED_ID_PATTERN,
      `${kind} must be prefixed by an immutable machine code like m1:<localId>`,
    );
}

export const AgentIdSchema = createScopedIdSchema("agentId");
export type AgentId = z.infer<typeof AgentIdSchema>;

export const TerminalIdSchema = createScopedIdSchema("terminalId");
export type TerminalId = z.infer<typeof TerminalIdSchema>;

/**
 * Opaque project identifier derived from a normalized git `origin` remote URL
 * (any git host: GitHub, GitLab, Gitea, self-hosted, etc.).
 */
export const RemoteRepoProjectIdSchema = z
  .string()
  .min(21)
  .max(69)
  .regex(
    REMOTE_REPO_PROJECT_ID_PATTERN,
    "remote_repo projectId must be an opaque repo:<hex> identifier",
  );
export type RemoteRepoProjectId = z.infer<typeof RemoteRepoProjectIdSchema>;

/**
 * Opaque machine-local project identifier for repositories without an `origin`
 * remote or non-repository folders, scoped by machineCode + hashed path.
 */
export const LocalProjectIdSchema = z
  .string()
  .min(25)
  .max(78)
  .regex(
    LOCAL_PROJECT_ID_PATTERN,
    "local projectId must be an opaque local:m<N>:<hex> identifier (never a filesystem path)",
  );
export type LocalProjectId = z.infer<typeof LocalProjectIdSchema>;

export const ProjectIdSchema = z.union([
  RemoteRepoProjectIdSchema,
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
