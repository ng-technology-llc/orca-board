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
      return roleRuntime.spawnRole(input, extra);
    },
    stopRole(input) {
      return roleRuntime.stopRole(input);
    },
    listQuota(input) {
      return roleRuntime.listQuota(input);
    },
  };
}
