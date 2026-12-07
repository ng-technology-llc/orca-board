import { randomBytes } from "node:crypto";
import type { SupportedRoleProvider } from "@orca-board/charters";
import {
  HubAlertIdSchema, HubAlertSchema,
  type AgentProvider, type ProjectId, type RoleKind, type SpawnRoleInput, type WorkGroupId,
} from "@orca-board/contract";
import type { ServerConfig } from "../../../adapters/config.ts";
import {
  CHECKER_TO_CHECKED_ROLE, checkProviderCapabilitiesForRole, doModelsMatch,
  listConfiguredRoleCapableProviders, resolveLiveRoleModelConfig, type ResolvedRoleModelConfig,
} from "../../../adapters/provider-capabilities.ts";
import type { StoredRoleInstanceRecord } from "../../../adapters/sqlite-role-runtime.ts";
import type { StoragePort } from "../../../adapters/sqlite-store.ts";
import type { RoleRuntimeError } from "./role-runtime-types.ts";

export interface RolePreflightSuccess {
  readonly ok: true;
  readonly modelConfig: ResolvedRoleModelConfig & { readonly provider: SupportedRoleProvider };
  readonly activeCountBeforeSpawn: number;
  readonly singleProviderFallback: boolean;
}

function isSupportedRoleProvider(provider: AgentProvider): provider is SupportedRoleProvider {
  return provider === "claude_code" || provider === "agy";
}

function countActiveConcurrentForScope(
  activeRecords: readonly StoredRoleInstanceRecord[],
  input: Pick<SpawnRoleInput, "projectId" | "role" | "workGroupId" | "issueNumber">,
): number {
  let count = 0;
  for (const rec of activeRecords) {
    const r = rec.roleInstance;
    if (r.role !== input.role || r.projectId !== input.projectId) continue;
    if (input.role === "liaison") { count += 1; continue; }
    if (r.workGroupId !== input.workGroupId) continue;
    if (input.role === "verifier" && r.issueNumber !== input.issueNumber) continue;
    count += 1;
  }
  return count;
}

function findCheckedPeerAssignment(params: {
  readonly checkedRole: RoleKind;
  readonly input: Pick<SpawnRoleInput, "projectId" | "workGroupId" | "issueNumber">;
  readonly allRecords: readonly StoredRoleInstanceRecord[];
  readonly config: Pick<ServerConfig, "models" | "providers">;
}): { readonly provider: AgentProvider; readonly model: string } {
  const matched = params.allRecords.find((rec) => {
    const r = rec.roleInstance;
    if (r.role !== params.checkedRole || r.projectId !== params.input.projectId) return false;
    if (r.workGroupId !== params.input.workGroupId) return false;
    return params.checkedRole !== "worker" || r.issueNumber === params.input.issueNumber;
  });
  if (matched !== undefined) {
    return { provider: matched.roleInstance.provider, model: matched.configuredModelRaw };
  }
  const configured = resolveLiveRoleModelConfig(params.checkedRole, params.config);
  return { provider: configured.provider, model: configured.model };
}

function saveCapabilityMissingAlert(params: {
  readonly store: StoragePort;
  readonly projectId: ProjectId;
  readonly workGroupId: WorkGroupId | null;
  readonly issueNumber: number | null;
  readonly provider: AgentProvider;
  readonly role: RoleKind;
  readonly missingCapability: string;
  readonly nowIso: string;
}): void {
  params.store.hub.saveHubAlert(
    HubAlertSchema.parse({
      alertId: HubAlertIdSchema.parse(`alt:${randomBytes(8).toString("hex")}`),
      kind: "capability_missing", severity: "critical",
      projectId: params.projectId, workGroupId: params.workGroupId,
      issueNumber: params.issueNumber, agentId: null,
      createdAt: params.nowIso, resolvedAt: null,
      params: { provider: params.provider, role: params.role, missingCapability: params.missingCapability },
    }),
  );
}

function saveSingleProviderFallbackAlert(params: {
  readonly store: StoragePort;
  readonly projectId: ProjectId;
  readonly workGroupId: WorkGroupId | null;
  readonly issueNumber: number | null;
  readonly provider: AgentProvider;
  readonly role: RoleKind;
  readonly nowIso: string;
}): void {
  params.store.hub.saveHubAlert(
    HubAlertSchema.parse({
      alertId: HubAlertIdSchema.parse(`alt:${randomBytes(8).toString("hex")}`),
      kind: "single_provider_fallback", severity: "warning",
      projectId: params.projectId, workGroupId: params.workGroupId,
      issueNumber: params.issueNumber, agentId: null,
      createdAt: params.nowIso, resolvedAt: null,
      params: { provider: params.provider, role: params.role },
    }),
  );
}

function checkCrossProviderRule(params: {
  readonly input: SpawnRoleInput;
  readonly provider: SupportedRoleProvider;
  readonly model: string;
  readonly config: Pick<ServerConfig, "models" | "providers">;
  readonly store: StoragePort;
  readonly nowIso: string;
}): { readonly ok: true; readonly singleProviderFallback: boolean } | RoleRuntimeError {
  const checkedRole = CHECKER_TO_CHECKED_ROLE[params.input.role];
  if (checkedRole === undefined) return { ok: true, singleProviderFallback: false };
  const allRecords = params.store.roleRuntime.listRoleInstances(true);
  const peer = findCheckedPeerAssignment({ checkedRole, input: params.input, allRecords, config: params.config });
  if (peer.provider !== params.provider) return { ok: true, singleProviderFallback: false };

  const configuredProviders = listConfiguredRoleCapableProviders(params.config);
  const canFallbackSameProvider =
    configuredProviders.length <= 1 && !doModelsMatch(params.provider, peer.model, params.model);
  if (!canFallbackSameProvider) {
    return { ok: false, code: "CROSS_PROVIDER_REQUIRED", role: params.input.role, conflictingProvider: peer.provider };
  }
  saveSingleProviderFallbackAlert({
    store: params.store, projectId: params.input.projectId, workGroupId: params.input.workGroupId,
    issueNumber: params.input.issueNumber, provider: params.provider, role: params.input.role, nowIso: params.nowIso,
  });
  return { ok: true, singleProviderFallback: true };
}

export function runRoleSpawnPreflight(params: {
  readonly input: SpawnRoleInput;
  readonly config: Pick<ServerConfig, "models" | "providers">;
  readonly store: StoragePort;
  readonly nowIso: string;
}): RolePreflightSuccess | RoleRuntimeError {
  const modelConfig = resolveLiveRoleModelConfig(params.input.role, params.config);
  const capCheck = checkProviderCapabilitiesForRole(modelConfig.provider, params.input.role);
  if (!capCheck.ok || !isSupportedRoleProvider(modelConfig.provider)) {
    const missing = !capCheck.ok ? capCheck.missingCapability : "role_agent_file";
    saveCapabilityMissingAlert({
      store: params.store, projectId: params.input.projectId, workGroupId: params.input.workGroupId,
      issueNumber: params.input.issueNumber, provider: modelConfig.provider, role: params.input.role,
      missingCapability: missing, nowIso: params.nowIso,
    });
    return {
      ok: false, code: "PROVIDER_CAPABILITY_MISSING",
      provider: modelConfig.provider, role: params.input.role, missingCapability: missing,
    };
  }
  const activeCountBeforeSpawn = countActiveConcurrentForScope(
    params.store.roleRuntime.listRoleInstances(false),
    params.input,
  );
  if (activeCountBeforeSpawn >= modelConfig.maxConcurrent) {
    return { ok: false, code: "ROLE_CONCURRENCY_LIMIT_REACHED", role: params.input.role, limit: modelConfig.maxConcurrent };
  }
  const crossCheck = checkCrossProviderRule({
    input: params.input, provider: modelConfig.provider, model: modelConfig.model,
    config: params.config, store: params.store, nowIso: params.nowIso,
  });
  if (!crossCheck.ok) return crossCheck;
  return {
    ok: true,
    modelConfig: { ...modelConfig, provider: modelConfig.provider },
    activeCountBeforeSpawn,
    singleProviderFallback: crossCheck.singleProviderFallback,
  };
}
