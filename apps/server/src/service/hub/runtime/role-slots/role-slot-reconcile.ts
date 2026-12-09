import { join } from "node:path";
import {
  LOCAL_MACHINE_CODE,
  RoleInstanceIdSchema,
  type AgentId,
  type MachineCode,
  type RoleInstanceId,
} from "@orca-board/contract";
import type { HerdrTerminal } from "../../../../adapters/herdr-types.ts";
import type { StoredHubRole } from "../../../../adapters/sqlite-hub-types.ts";
import { buildScopedIds, parseHerdrAddress } from "../../../board-helpers.ts";
import type { HubSlotTerminalReconcileResult } from "../../hub-types.ts";
import type { CreateHubRoleRuntimeOptions } from "../role-runtime-types.ts";
import { cleanupStagedRoleDir } from "../role-staging.ts";

const ROLE_SLOT_KEY_LABEL = "orca.role_slot_key";
const ROLE_INSTANCE_ID_LABEL = "orca.role_instance_id";

function resolveTerminalMachineCode(
  options: CreateHubRoleRuntimeOptions,
  machineName: string | null,
): MachineCode | null {
  if (machineName === null) return LOCAL_MACHINE_CODE;
  const matched = options.boardService
    .listMachineStates()
    .find((m) => m.hcMachineName === machineName);
  return matched?.machineCode ?? null;
}

function isInstanceMatchingSlot(params: {
  readonly options: CreateHubRoleRuntimeOptions;
  readonly role: StoredHubRole;
  readonly agentId: AgentId;
  readonly terminalId: StoredHubRole["terminalId"];
  readonly rawInstanceId: string | undefined;
  readonly nowIso: string;
}): boolean {
  const { options, role, agentId, terminalId, rawInstanceId, nowIso } = params;
  if (role.desiredState !== "running" || role.trippedReason !== null) return false;
  if (role.agentId !== agentId) return false;
  if (role.terminalId !== null && role.terminalId !== terminalId) return false;
  if (rawInstanceId === undefined) return false;
  const parsedId = RoleInstanceIdSchema.safeParse(rawInstanceId);
  if (!parsedId.success) return false;
  const rec = options.store.roleRuntime.getRoleInstance(parsedId.data);
  if (rec === null) return false;
  const inst = rec.roleInstance;
  if (rec.roleSlotKey !== role.roleSlotKey || inst.agentId !== agentId || inst.lifecycleState !== "running") {
    return false;
  }
  if (inst.isolationMode === "ai_account" && inst.machineCode === LOCAL_MACHINE_CODE) return false;
  if (inst.isolationMode === "owner_account_degraded" && !role.allowUnisolatedFallback) return false;
  return options.store.hasValidCredentialForAgent(agentId, nowIso);
}

async function cleanupUnmatchedSlotTerminal(params: {
  readonly options: CreateHubRoleRuntimeOptions;
  readonly term: HerdrTerminal;
  readonly agentId: AgentId | null;
  readonly machineCode: MachineCode | null;
  readonly machineName: string | null;
  readonly rawInstanceId: string | undefined;
  readonly nowIso: string;
}): Promise<void> {
  const { options, term, agentId, machineCode, machineName, rawInstanceId, nowIso } = params;
  if (options.herdrClient.interruptTerminal !== undefined) {
    await options.herdrClient
      .interruptTerminal({ terminal: term.address, timeoutSeconds: 5 })
      .catch((err: unknown) => {
        options.logger.warn("hub_reconcile_interrupt_unmatched_failed", { terminal: term.address, error: err });
      });
  }
  if (agentId !== null) options.authService.revokeCredentialsForAgent(agentId);

  const parsedId = rawInstanceId !== undefined ? RoleInstanceIdSchema.safeParse(rawInstanceId) : null;
  const roleInstanceId: RoleInstanceId | null = parsedId !== null && parsedId.success ? parsedId.data : null;
  const rec =
    (roleInstanceId !== null ? options.store.roleRuntime.getRoleInstance(roleInstanceId) : null) ??
    (agentId !== null ? options.store.roleRuntime.getRoleInstanceByAgentId(agentId) : null);

  const timeoutSeconds = options.loadLiveConfig().herdr.remote_exec_timeout_seconds;
  if (rec !== null) {
    const state = rec.roleInstance.lifecycleState;
    if (state === "starting" || state === "running" || state === "stopping") {
      options.store.roleRuntime.updateRoleLifecycle({
        roleInstanceId: rec.roleInstance.roleInstanceId,
        lifecycleState: "stopped",
        stoppedAt: nowIso,
        updatedAt: nowIso,
      });
    }
    await cleanupStagedRoleDir({
      location: rec.stagedLocation, machineName: rec.stagedMachineName, dirPath: rec.stagedDirPath,
      herdrClient: options.herdrClient, timeoutSeconds,
    }).catch((err: unknown) => {
      options.logger.debug("hub_reconcile_staged_cleanup_failed", { terminal: term.address, error: err });
    });
    return;
  }

  if (roleInstanceId !== null && machineCode === LOCAL_MACHINE_CODE) {
    const dirPath = join(options.loadLiveConfig().paths.stateDir, "roles", roleInstanceId);
    await cleanupStagedRoleDir({
      location: "local", machineName, dirPath, herdrClient: options.herdrClient, timeoutSeconds,
    }).catch((err: unknown) => {
      options.logger.debug("hub_reconcile_orphan_staged_cleanup_failed", { terminal: term.address, error: err });
    });
  }
}

interface ReconcileState {
  readonly rolesBySlotKey: ReadonlyMap<string, StoredHubRole>;
  readonly keptSlotKeys: Set<string>;
  readonly keptAgentIds: Set<AgentId>;
  readonly liveAgentIds: Set<AgentId>;
  readonly cleanedAgentIds: AgentId[];
}

async function reconcileSingleLiveTerminal(params: {
  readonly options: CreateHubRoleRuntimeOptions;
  readonly term: HerdrTerminal;
  readonly state: ReconcileState;
  readonly nowIso: string;
}): Promise<void> {
  const { options, term, state, nowIso } = params;
  const parsedAddr = parseHerdrAddress(term.address);
  const machineCode = resolveTerminalMachineCode(options, parsedAddr.hcMachineName);
  const scoped = machineCode !== null ? buildScopedIds(machineCode, parsedAddr.rawLocalId) : null;
  if (scoped !== null) state.liveAgentIds.add(scoped.agentId);

  const slotKey = term.labels[ROLE_SLOT_KEY_LABEL];
  if (slotKey === undefined) return;

  const role = state.rolesBySlotKey.get(slotKey);
  const rawInstanceId = term.labels[ROLE_INSTANCE_ID_LABEL];
  const matched =
    role !== undefined &&
    scoped !== null &&
    !state.keptSlotKeys.has(slotKey) &&
    isInstanceMatchingSlot({
      options, role, agentId: scoped.agentId, terminalId: scoped.terminalId, rawInstanceId, nowIso,
    });

  if (matched) {
    state.keptSlotKeys.add(slotKey);
    state.keptAgentIds.add(scoped.agentId);
    return;
  }

  await cleanupUnmatchedSlotTerminal({
    options, term, agentId: scoped?.agentId ?? null, machineCode,
    machineName: parsedAddr.hcMachineName, rawInstanceId, nowIso,
  });
  if (scoped !== null) {
    state.liveAgentIds.delete(scoped.agentId);
    state.cleanedAgentIds.push(scoped.agentId);
  }
}

function pruneDeadHubSlotInstances(
  options: CreateHubRoleRuntimeOptions,
  state: ReconcileState,
  nowIso: string,
): void {
  for (const rec of options.store.roleRuntime.listRoleInstances(false)) {
    const inst = rec.roleInstance;
    if (!state.rolesBySlotKey.has(rec.roleSlotKey)) continue;
    if (state.keptAgentIds.has(inst.agentId) || state.liveAgentIds.has(inst.agentId)) continue;
    options.authService.revokeCredentialsForAgent(inst.agentId);
    options.store.roleRuntime.updateRoleLifecycle({
      roleInstanceId: inst.roleInstanceId, lifecycleState: "stopped", stoppedAt: nowIso, updatedAt: nowIso,
    });
  }
}

/**
 * Reconciles ONLY terminals carrying `orca.role_slot_key` (ADR 0023 §1, #259 2①).
 * Never touches `orca run` terminals or owner-spawned role terminals.
 */
export async function reconcileHubSlotTerminals(params: {
  readonly options: CreateHubRoleRuntimeOptions;
  readonly roles: readonly StoredHubRole[];
  readonly nowIso: string;
}): Promise<HubSlotTerminalReconcileResult> {
  const { options, roles, nowIso } = params;
  const listed = await options.herdrClient.listTerminals();
  const state: ReconcileState = {
    rolesBySlotKey: new Map(roles.map((r) => [r.roleSlotKey, r])),
    keptSlotKeys: new Set<string>(),
    keptAgentIds: new Set<AgentId>(),
    liveAgentIds: new Set<AgentId>(),
    cleanedAgentIds: [],
  };

  for (const term of listed.terminals) {
    if (term.state !== "live") continue;
    await reconcileSingleLiveTerminal({ options, term, state, nowIso });
  }
  pruneDeadHubSlotInstances(options, state, nowIso);
  return { keptRoleSlotKeys: [...state.keptSlotKeys], cleanedAgentIds: state.cleanedAgentIds };
}
