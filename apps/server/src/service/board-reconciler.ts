import {
  LOCAL_MACHINE_CODE,
  type AgentId,
  type AgentIsolationMode,
  type AgentProvider,
  type AgentSummary,
  type MachineCode,
  type PlainTerminalSummary,
  type ProjectSummary,
  type TerminalId,
} from "@orca-board/contract";
import type { HerdrTerminal } from "../adapters/herdr-types.ts";
import { sanitizeExecutableName, sanitizeTerminalTitle } from "../adapters/path-scrubber.ts";
import type { ProjectResolverPort } from "../adapters/project-resolver.ts";
import type { StoragePort, StoredAgentRecord } from "../adapters/sqlite-store.ts";
import type { TerminalParentLabels } from "./board-helpers.ts";
import {
  classifyTerminalExit,
  computeLiveAgentStatus,
  extractAgentActivity,
  extractAgentDisplayName,
} from "./status-calculator.ts";

export interface ResolvedMachineTarget {
  readonly machineCode: MachineCode;
  readonly hcMachineName: string | null;
  readonly machineConnected: boolean;
}

export type ReconcileOutcome =
  | { readonly action: "remove"; readonly deletePersisted: boolean }
  | {
      readonly action: "publish";
      readonly summary: AgentSummary;
      readonly project: ProjectSummary;
      readonly activity: string | null;
    };

function getEffectiveCwd(terminal: HerdrTerminal): string {
  const fgCwd = terminal.foreground?.cwd;
  return fgCwd !== undefined && fgCwd.length > 0 ? fgCwd : terminal.cwd;
}

function computeStatusSinceIso(params: {
  readonly terminal: HerdrTerminal;
  readonly nextStatus: AgentSummary["status"];
  readonly nextWaitingKind: AgentSummary["waitingKind"];
  readonly prev: AgentSummary | undefined;
}): string {
  const { terminal, prev } = params;
  if (
    terminal.state === "finished" &&
    terminal.finished_ms !== null &&
    terminal.finished_ms !== undefined
  ) {
    return new Date(terminal.finished_ms).toISOString();
  }
  const sameStatus =
    prev !== undefined &&
    prev.status === params.nextStatus &&
    prev.waitingKind === params.nextWaitingKind;
  if (sameStatus) {
    if (terminal.status_ms !== null && terminal.status_ms !== undefined) {
      const reportedIso = new Date(terminal.status_ms).toISOString();
      return reportedIso > prev.statusSince ? reportedIso : prev.statusSince;
    }
    return prev.statusSince;
  }
  if (terminal.status_ms !== null && terminal.status_ms !== undefined) {
    return new Date(terminal.status_ms).toISOString();
  }
  return new Date(terminal.created_ms).toISOString();
}

export function buildRestoredProject(
  record: StoredAgentRecord,
): ProjectSummary | null {
  if (
    record.lastProjectId === null ||
    record.lastProjectKind === null ||
    record.lastProjectName === null
  ) {
    return null;
  }
  if (
    record.lastProjectKind === "remote_repo" &&
    record.lastProjectId.startsWith("repo:")
  ) {
    return {
      kind: "remote_repo",
      id: record.lastProjectId,
      machineCode: null,
      name: record.lastProjectName,
    };
  }
  if (
    record.lastProjectKind === "local" &&
    record.lastProjectId.startsWith("local:")
  ) {
    return {
      kind: "local",
      id: record.lastProjectId,
      machineCode: record.machineCode,
      name: record.lastProjectName,
    };
  }
  return null;
}

/**
 * Authoritative fail-closed agent isolation mode resolution (ADR 0018 & decisions #52/#55):
 * - Terminal labels are untrusted and can NEVER prove `ai_account`.
 * - `ai_account` is granted ONLY when an authoritative `hub_role_instances` record
 *   exists for `agentId` with `isolationMode === "ai_account"` AND `machineCode !== m1`.
 * - `m1` (`LOCAL_MACHINE_CODE`) is always the owner's system account and can only be
 *   `owner_account_degraded` (when confirmed by `hub_role_instances`) or `owner_account_manual`.
 * - Terminals without an authoritative `hub_role_instances` record default fail-closed to
 *   `owner_account_manual` (unisolated).
 */
export function resolveAuthoritativeAgentIsolationMode(
  machineCode: MachineCode,
  store: StoragePort,
  agentId: AgentId,
): AgentIsolationMode {
  const fromRole = store.roleRuntime.getRoleInstanceByAgentId(agentId)?.roleInstance.isolationMode;
  if (fromRole === "owner_account_degraded") {
    return "owner_account_degraded";
  }
  if (fromRole === "ai_account" && machineCode !== LOCAL_MACHINE_CODE) {
    return "ai_account";
  }
  return "owner_account_manual";
}

export async function projectFinishedTerminal(params: {
  readonly terminal: HerdrTerminal;
  readonly machineInfo: ResolvedMachineTarget;
  readonly agentId: AgentId;
  readonly terminalId: TerminalId;
  readonly parentLabels: TerminalParentLabels;
  readonly provider: AgentProvider;
  readonly nowDate: Date;
  readonly crashedAgentRetentionHours: number;
  readonly projectResolver: ProjectResolverPort;
  readonly store: StoragePort;
}): Promise<ReconcileOutcome> {
  if (classifyTerminalExit(params.terminal) === "normal") {
    return { action: "remove", deletePersisted: true };
  }
  const crashMs = params.terminal.finished_ms ?? params.nowDate.getTime();
  const nowIso = params.nowDate.toISOString();
  const expiresAtIso = new Date(
    crashMs + params.crashedAgentRetentionHours * 3600 * 1000,
  ).toISOString();
  if (expiresAtIso <= nowIso) {
    return { action: "remove", deletePersisted: true };
  }

  const project = await params.projectResolver.resolveProject({
    machineCode: params.machineInfo.machineCode,
    hcMachineName: params.machineInfo.hcMachineName,
    cwd: getEffectiveCwd(params.terminal),
    machineConnected: params.machineInfo.machineConnected,
  });
  const crashedAtIso = new Date(crashMs).toISOString();
  const displayName = extractAgentDisplayName(params.terminal);
  params.store.upsertAgentRecord({
    agentId: params.agentId,
    terminalId: params.terminalId,
    machineCode: params.machineInfo.machineCode,
    provider: params.provider,
    crashedAt: crashedAtIso,
    crashExpiresAt: expiresAtIso,
    lastProjectId: project.id,
    lastProjectKind: project.kind,
    lastProjectName: project.name,
    lastName: displayName,
    updatedAt: nowIso,
  });
  const isolationMode = resolveAuthoritativeAgentIsolationMode(
    params.machineInfo.machineCode,
    params.store,
    params.agentId,
  );
  const summary: AgentSummary = {
    id: params.agentId, terminalId: params.terminalId, machineCode: params.machineInfo.machineCode,
    machineLabel: params.machineInfo.hcMachineName, projectId: project.id, name: displayName,
    ...params.parentLabels,
    provider: params.provider, status: "error", waitingKind: null, statusSince: crashedAtIso,
    activity: null, turnSeq: params.terminal.turn, isolationMode,
  };
  return { action: "publish", summary, project, activity: null };
}

function buildLiveSummary(params: {
  readonly agentId: AgentId;
  readonly terminalId: TerminalId;
  readonly parentLabels: TerminalParentLabels;
  readonly machineInfo: ResolvedMachineTarget;
  readonly project: ProjectSummary;
  readonly displayName: string;
  readonly provider: AgentProvider;
  readonly computed: ReturnType<typeof computeLiveAgentStatus>;
  readonly statusSince: string;
  readonly activity: string | null;
  readonly turnSeq: number;
  readonly isolationMode: AgentIsolationMode;
}): AgentSummary {
  const base = {
    id: params.agentId,
    terminalId: params.terminalId,
    machineCode: params.machineInfo.machineCode,
    machineLabel: params.machineInfo.hcMachineName,
    projectId: params.project.id,
    name: params.displayName,
    ...params.parentLabels,
    provider: params.provider,
    statusSince: params.statusSince,
    activity: params.activity,
    turnSeq: params.turnSeq,
    isolationMode: params.isolationMode,
  };
  return params.computed.status === "waiting"
    ? { ...base, status: "waiting", waitingKind: params.computed.waitingKind }
    : { ...base, status: params.computed.status, waitingKind: null };
}

export async function projectLiveTerminal(params: {
  readonly terminal: HerdrTerminal;
  readonly machineInfo: ResolvedMachineTarget;
  readonly agentId: AgentId;
  readonly terminalId: TerminalId;
  readonly parentLabels: TerminalParentLabels;
  readonly provider: AgentProvider;
  readonly prevSummary: AgentSummary | undefined;
  readonly nowIso: string;
  readonly projectResolver: ProjectResolverPort;
  readonly store: StoragePort;
}): Promise<ReconcileOutcome> {
  const project = await params.projectResolver.resolveProject({
    machineCode: params.machineInfo.machineCode,
    hcMachineName: params.machineInfo.hcMachineName,
    cwd: getEffectiveCwd(params.terminal),
    machineConnected: params.machineInfo.machineConnected,
  });
  const displayName = extractAgentDisplayName(params.terminal);
  const saved = params.store.upsertAgentRecord({
    agentId: params.agentId, terminalId: params.terminalId, machineCode: params.machineInfo.machineCode,
    provider: params.provider, crashedAt: null, crashExpiresAt: null,
    lastProjectId: project.id, lastProjectKind: project.kind, lastProjectName: project.name,
    lastName: displayName, updatedAt: params.nowIso,
  });
  const computed = computeLiveAgentStatus({
    status: params.terminal.status, reported: params.terminal.reported,
    turn: params.terminal.turn, readUpToTurn: saved.readUpToTurn,
  });
  const statusSince = computeStatusSinceIso({
    terminal: params.terminal, nextStatus: computed.status,
    nextWaitingKind: computed.waitingKind, prev: params.prevSummary,
  });
  const activity = extractAgentActivity(params.terminal);
  const summary = buildLiveSummary({
    agentId: params.agentId, terminalId: params.terminalId, parentLabels: params.parentLabels, machineInfo: params.machineInfo,
    project, displayName, provider: params.provider, computed, statusSince, activity,
    turnSeq: params.terminal.turn,
    isolationMode: resolveAuthoritativeAgentIsolationMode(
      params.machineInfo.machineCode,
      params.store,
      params.agentId,
    ),
  });
  return { action: "publish", summary, project, activity };
}

export async function projectLivePlainTerminal(params: {
  readonly terminal: HerdrTerminal;
  readonly machineInfo: ResolvedMachineTarget;
  readonly terminalId: TerminalId;
  readonly parentLabels: TerminalParentLabels;
  readonly projectResolver: ProjectResolverPort;
  readonly homeDir?: string;
}): Promise<{
  readonly summary: PlainTerminalSummary;
  readonly project: ProjectSummary;
}> {
  const project = await params.projectResolver.resolveProject({
    machineCode: params.machineInfo.machineCode,
    hcMachineName: params.machineInfo.hcMachineName,
    cwd: getEffectiveCwd(params.terminal),
    machineConnected: params.machineInfo.machineConnected,
  });
  const rawCommand =
    params.terminal.foreground?.name ?? params.terminal.argv[0] ?? null;
  const reachability =
    params.machineInfo.machineCode !== LOCAL_MACHINE_CODE &&
    !params.machineInfo.machineConnected
      ? { machineReachable: false as const }
      : {};
  const summary: PlainTerminalSummary = {
    id: params.terminalId,
    machineCode: params.machineInfo.machineCode,
    machineLabel: params.machineInfo.hcMachineName,
    projectId: project.id,
    name: extractAgentDisplayName(params.terminal),
    ...params.parentLabels,
    title: sanitizeTerminalTitle(params.terminal.title, params.homeDir),
    command: sanitizeExecutableName(rawCommand),
    startedAt: new Date(params.terminal.created_ms).toISOString(),
    ...reachability,
  };
  return { summary, project };
}
