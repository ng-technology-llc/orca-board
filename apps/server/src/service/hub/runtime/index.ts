import type { HerdrDispatchPort } from "../../../adapters/herdr-dispatch.ts";
import type { HubRoleRuntimePort } from "../hub-types.ts";

/**
 * Capability seam for the Hub's role runtime (#110) per ADR 0022.
 *
 * Intentionally excluded from `apps/server/src/service/hub/index.ts`:
 * only the server composition root and owner role-launch exit may import
 * this entry point, while implementations inside `service/hub/runtime/`
 * receive `HerdrDispatchPort` directly.
 */
export interface HubRoleRuntimeCapabilities {
  readonly herdrDispatch: HerdrDispatchPort;
}

export type HubRoleRuntimeFactory = (
  capabilities: HubRoleRuntimeCapabilities,
) => HubRoleRuntimePort;

export { createHubRoleRuntime } from "./role-runtime-service.ts";
export type {
  HubRoleRuntimeService,
  IsolationCheckerPort,
  RoleRuntimeError,
  RoleTranscriptSourcePort,
  SpawnRoleExtraContext,
  SpawnRoleResult,
  StopRoleResult,
} from "./role-runtime-types.ts";
