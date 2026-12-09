import type {
  Identity,
  ListQuotaInput,
  ListQuotaOutput,
  ListRolesInput,
  ListRolesOutput,
  SpawnRoleInput,
  StopRoleInput,
} from "@orca-board/contract";
import { ConfigValidationError } from "../adapters/config.ts";
import type {
  HubRoleRuntimeService,
  RoleRuntimeError,
  SpawnRoleExtraContext,
  SpawnRoleResult,
  StopRoleResult,
} from "./hub/runtime/index.ts";

export type { RoleRuntimeError };

export function isConfigValidationError(err: unknown): err is Error {
  return err instanceof ConfigValidationError;
}

export interface OwnerRoleSpawnService {
  listRoles(identity: Identity, input: ListRolesInput): ListRolesOutput;
  spawnRole(input: SpawnRoleInput, extra?: SpawnRoleExtraContext): Promise<SpawnRoleResult>;
  stopRole(input: StopRoleInput): Promise<StopRoleResult>;
  listQuota(input: ListQuotaInput): Promise<ListQuotaOutput>;
}

/**
 * Dedicated owner role-spawning exit per ADR 0022.
 * Only the server composition root (`index.ts` / `*-assembly.ts`) and the
 * dedicated route (`owner-role-spawn-route.ts`) may import this module.
 */
export function createOwnerRoleSpawnService(
  roleRuntime: HubRoleRuntimeService,
): OwnerRoleSpawnService {
  return {
    listRoles(identity, input) {
      return roleRuntime.listRoles(identity, input);
    },
    spawnRole(input, extra) {
      if (extra === undefined) return roleRuntime.spawnRole(input);
      const ownerExtra: SpawnRoleExtraContext = {
        ...(extra.cwd !== undefined ? { cwd: extra.cwd } : {}),
        ...(extra.excludedSlots !== undefined ? { excludedSlots: extra.excludedSlots } : {}),
        ...(extra.requireAccountSwitch !== undefined ? { requireAccountSwitch: extra.requireAccountSwitch } : {}),
        ...(extra.refreshQuota !== undefined ? { refreshQuota: extra.refreshQuota } : {}),
        ...(extra.handoffSummary !== undefined ? { handoffSummary: extra.handoffSummary } : {}),
        ...(extra.planSummary !== undefined ? { planSummary: extra.planSummary } : {}),
        ...(extra.progressNote !== undefined ? { progressNote: extra.progressNote } : {}),
        ...(extra.charterOverride !== undefined ? { charterOverride: extra.charterOverride } : {}),
      };
      return roleRuntime.spawnRole(input, ownerExtra);
    },
    stopRole(input) {
      return roleRuntime.stopRole(input);
    },
    listQuota(input) {
      return roleRuntime.listQuota(input);
    },
  };
}
