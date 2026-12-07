import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import {
  HubAlertIdSchema, HubAlertSchema, extractLocalProjectMachineCode,
  type AgentId, type AgentProvider, type MachineCode, type ProjectId, type QuotaProvider,
  type RoleHandoffReason, type RoleInstanceId, type SpawnRoleInput, type WorkGroupId,
} from "@orca-board/contract";
import { doModelsMatch, toContractModelName } from "../../../adapters/provider-capabilities.ts";
import { parseStopFailureStdin, readStopFailureSignalFile } from "../../../adapters/role-stop-failure-hook.ts";
import {
  buildRoleHandoffSummary, detectAgyLogQuotaExhausted, inspectRoleTranscriptText,
} from "../../../adapters/role-transcript-inspector.ts";
import type { StoredRoleInstanceRecord } from "../../../adapters/sqlite-role-runtime.ts";
import type { StoragePort } from "../../../adapters/sqlite-store.ts";
import type {
  QuotaFailoverOutcome, RoleTranscriptSourcePort, SpawnRoleExtraContext,
  SpawnRoleResult, StopRoleResult, VerifyRoleModelOutcome,
} from "./role-runtime-types.ts";

export function buildFallbackScopeKey(projectId: ProjectId, workGroupId: WorkGroupId | null): string {
  return workGroupId !== null ? `wg:${workGroupId}` : `proj:${projectId}`;
}

export function resolveRestartMachineCode(rec: StoredRoleInstanceRecord): MachineCode | undefined {
  const r = rec.roleInstance;
  if (r.isolationMode === "owner_account_degraded" && extractLocalProjectMachineCode(r.projectId) === null) {
    return undefined;
  }
  return r.machineCode;
}

function isQuotaProvider(provider: AgentProvider): provider is QuotaProvider {
  return provider === "claude_code" || provider === "agy" || provider === "codex";
}

function buildAccumulatedExcludedSlots(rec: StoredRoleInstanceRecord): ReadonlySet<number> {
  const slots = new Set<number>(rec.exhaustedSlots ?? []);
  if (rec.roleInstance.accountSlot !== null) {
    slots.add(rec.roleInstance.accountSlot);
  }
  return slots;
}

function saveModelMismatchAlert(params: {
  readonly store: StoragePort;
  readonly record: StoredRoleInstanceRecord;
  readonly actualModel: string;
  readonly blacklistedSlot: number | null;
  readonly nowIso: string;
}): void {
  const r = params.record.roleInstance;
  params.store.hub.saveHubAlert(
    HubAlertSchema.parse({
      alertId: HubAlertIdSchema.parse(`alt:${randomBytes(8).toString("hex")}`),
      kind: "model_verification_mismatch", severity: "critical",
      projectId: r.projectId, workGroupId: r.workGroupId, issueNumber: r.issueNumber,
      agentId: r.agentId, createdAt: params.nowIso, resolvedAt: null,
      params: {
        provider: r.provider, expectedModel: r.configuredModel,
        actualModel: toContractModelName(params.actualModel), blacklistedAccountSlot: params.blacklistedSlot,
      },
    }),
  );
}

export function saveQuotaExhaustedAlert(params: {
  readonly store: StoragePort;
  readonly projectId: ProjectId;
  readonly workGroupId: WorkGroupId | null;
  readonly issueNumber: number | null;
  readonly agentId: AgentId | null;
  readonly provider: QuotaProvider;
  readonly nowIso: string;
}): void {
  params.store.hub.saveHubAlert(
    HubAlertSchema.parse({
      alertId: HubAlertIdSchema.parse(`alt:${randomBytes(8).toString("hex")}`),
      kind: "quota_exhausted", severity: "critical",
      projectId: params.projectId, workGroupId: params.workGroupId, issueNumber: params.issueNumber,
      agentId: params.agentId, createdAt: params.nowIso, resolvedAt: null,
      params: { provider: params.provider, pool: null },
    }),
  );
}

export interface VerificationFailoverDeps {
  readonly store: StoragePort;
  readonly transcriptSource: RoleTranscriptSourcePort | undefined;
  readonly homeDir: string | undefined;
  readonly now: () => Date;
  readonly stopRole: (input: {
    readonly roleInstanceId: RoleInstanceId;
    readonly reason: "model_mismatch" | "quota_exhausted";
  }) => Promise<StopRoleResult>;
  readonly spawnRole: (input: SpawnRoleInput, extra?: SpawnRoleExtraContext) => Promise<SpawnRoleResult>;
  readonly resolveMachineName: (machineCode: MachineCode) => string | null;
}

export async function readTranscriptForRecord(
  deps: Pick<VerificationFailoverDeps, "transcriptSource" | "resolveMachineName">,
  rec: StoredRoleInstanceRecord,
  window: "tail" | "head_and_tail" = "tail",
): Promise<string | null> {
  if (deps.transcriptSource === undefined) return null;
  const r = rec.roleInstance;
  return deps.transcriptSource.readTranscriptText({
    agentId: r.agentId, provider: r.provider, machineCode: r.machineCode,
    hcMachineName: rec.stagedMachineName ?? deps.resolveMachineName(r.machineCode),
    window,
  });
}

async function readAuxiliaryFileForRecord(
  deps: VerificationFailoverDeps,
  rec: StoredRoleInstanceRecord,
  filePath: string,
): Promise<string | null> {
  if (deps.transcriptSource?.readAuxiliaryTextFile !== undefined) {
    return deps.transcriptSource.readAuxiliaryTextFile({
      location: rec.stagedLocation, machineName: rec.stagedMachineName, filePath,
    });
  }
  if (rec.stagedLocation !== "local") return null;
  try {
    return readFileSync(filePath, "utf8");
  } catch (err: unknown) {
    if (err instanceof Error) return null;
    throw err;
  }
}

async function handleModelMismatchAndRestart(params: {
  readonly deps: VerificationFailoverDeps;
  readonly rec: StoredRoleInstanceRecord;
  readonly normalizedActual: string;
  readonly rawTranscript: string;
  readonly nowIso: string;
}): Promise<VerifyRoleModelOutcome> {
  const { deps, rec, normalizedActual, nowIso } = params;
  const r = rec.roleInstance;
  deps.store.roleRuntime.updateRoleVerification({
    roleInstanceId: r.roleInstanceId, status: "mismatched", verifiedModel: normalizedActual, updatedAt: nowIso,
  });
  if (r.accountSlot !== null && isQuotaProvider(r.provider)) {
    deps.store.roleRuntime.recordAccountFallbackBlacklist({
      scopeKey: buildFallbackScopeKey(r.projectId, r.workGroupId),
      provider: r.provider, accountSlot: r.accountSlot,
      expectedModel: r.configuredModel, actualModel: normalizedActual, blacklistedAt: nowIso,
    });
  }
  await deps.stopRole({ roleInstanceId: r.roleInstanceId, reason: "model_mismatch" });

  if (r.accountSlot === null) {
    saveModelMismatchAlert({ store: deps.store, record: rec, actualModel: normalizedActual, blacklistedSlot: null, nowIso });
    return {
      status: "mismatched_exhausted", expectedModel: r.configuredModel, actualModel: normalizedActual,
      blacklistedSlot: null, replacementRoleInstance: null,
    };
  }
  const handoffSummary = buildRoleHandoffSummary({
    role: r.role, reason: "model_mismatch_retry", issueNumber: r.issueNumber,
    previousProvider: r.provider, previousTranscriptText: params.rawTranscript,
    ...(deps.homeDir !== undefined ? { homeDir: deps.homeDir } : {}),
  });
  const restartMachine = resolveRestartMachineCode(rec);
  const restarted = await deps.spawnRole(
    {
      projectId: r.projectId, role: r.role, workGroupId: r.workGroupId, issueNumber: r.issueNumber,
      ...(restartMachine !== undefined ? { machineCode: restartMachine } : {}),
      allowUnisolatedFallback: r.isolationMode === "owner_account_degraded",
      handoffReason: "model_mismatch_retry",
    },
    {
      excludedSlots: buildAccumulatedExcludedSlots(rec),
      requireAccountSwitch: true,
      handoffSummary,
    },
  );
  if (restarted.ok) {
    return {
      status: "mismatched_restarted", expectedModel: r.configuredModel, actualModel: normalizedActual,
      blacklistedSlot: r.accountSlot, replacementRoleInstance: restarted.output.roleInstance,
    };
  }
  saveModelMismatchAlert({ store: deps.store, record: rec, actualModel: normalizedActual, blacklistedSlot: r.accountSlot, nowIso });
  return {
    status: "mismatched_exhausted", expectedModel: r.configuredModel, actualModel: normalizedActual,
    blacklistedSlot: r.accountSlot, replacementRoleInstance: null,
  };
}

export async function runVerifyRoleModelAfterFirstTurn(
  deps: VerificationFailoverDeps,
  roleInstanceId: RoleInstanceId,
): Promise<VerifyRoleModelOutcome> {
  const rec = deps.store.roleRuntime.getRoleInstance(roleInstanceId);
  if (rec === null) {
    return { status: "pending", expectedModel: "", actualModel: null, blacklistedSlot: null, replacementRoleInstance: null };
  }
  const r = rec.roleInstance;
  if (r.modelVerificationStatus === "matched") {
    return { status: "matched", expectedModel: r.configuredModel, actualModel: r.verifiedModel, blacklistedSlot: null, replacementRoleInstance: null };
  }
  if (r.modelVerificationStatus === "mismatched") {
    return { status: "mismatched_exhausted", expectedModel: r.configuredModel, actualModel: r.verifiedModel, blacklistedSlot: r.accountSlot, replacementRoleInstance: null };
  }
  const rawTranscript = await readTranscriptForRecord(deps, rec, "head_and_tail");
  const observed = rawTranscript !== null ? inspectRoleTranscriptText(r.provider, rawTranscript).observedModel : null;
  if (rawTranscript === null || observed === null) {
    return { status: "pending", expectedModel: r.configuredModel, actualModel: null, blacklistedSlot: null, replacementRoleInstance: null };
  }
  const nowIso = deps.now().toISOString();
  const normalizedActual = toContractModelName(observed);
  if (doModelsMatch(r.provider, rec.configuredModelRaw, observed, rec.configuredEffort ?? undefined)) {
    deps.store.roleRuntime.updateRoleVerification({ roleInstanceId, status: "matched", verifiedModel: normalizedActual, updatedAt: nowIso });
    return { status: "matched", expectedModel: r.configuredModel, actualModel: normalizedActual, blacklistedSlot: null, replacementRoleInstance: null };
  }
  return handleModelMismatchAndRestart({ deps, rec, normalizedActual, rawTranscript, nowIso });
}

export async function runRoleQuotaExhaustedFailover(
  deps: VerificationFailoverDeps,
  roleInstanceId: RoleInstanceId,
  context?: { readonly planSummary?: string | null; readonly progressNote?: string | null; readonly reason?: RoleHandoffReason },
): Promise<QuotaFailoverOutcome> {
  const rec = deps.store.roleRuntime.getRoleInstance(roleInstanceId);
  if (rec === null) {
    return { status: "not_found", previousRoleInstanceId: roleInstanceId, replacementRoleInstance: null, handoffSummary: null };
  }
  const r = rec.roleInstance;
  const rawTranscript = await readTranscriptForRecord(deps, rec, "tail");
  await deps.stopRole({ roleInstanceId, reason: "quota_exhausted" });

  const handoffSummary = buildRoleHandoffSummary({
    role: r.role, reason: context?.reason ?? "quota_failover", issueNumber: r.issueNumber,
    ...(context?.planSummary !== undefined ? { planSummary: context.planSummary } : {}),
    ...(context?.progressNote !== undefined ? { progressNote: context.progressNote } : {}),
    previousProvider: r.provider, previousTranscriptText: rawTranscript,
    ...(deps.homeDir !== undefined ? { homeDir: deps.homeDir } : {}),
  });
  if (r.accountSlot !== null) {
    const restartMachine = resolveRestartMachineCode(rec);
    const restarted = await deps.spawnRole(
      {
        projectId: r.projectId, role: r.role, workGroupId: r.workGroupId, issueNumber: r.issueNumber,
        ...(restartMachine !== undefined ? { machineCode: restartMachine } : {}),
        allowUnisolatedFallback: r.isolationMode === "owner_account_degraded",
        handoffReason: context?.reason ?? "quota_failover",
      },
      {
        excludedSlots: buildAccumulatedExcludedSlots(rec),
        requireAccountSwitch: true,
        refreshQuota: true,
        handoffSummary,
      },
    );
    if (restarted.ok) {
      return { status: "restarted", previousRoleInstanceId: roleInstanceId, replacementRoleInstance: restarted.output.roleInstance, handoffSummary };
    }
  }
  if (isQuotaProvider(r.provider)) {
    saveQuotaExhaustedAlert({
      store: deps.store, projectId: r.projectId, workGroupId: r.workGroupId,
      issueNumber: r.issueNumber, agentId: r.agentId, provider: r.provider, nowIso: deps.now().toISOString(),
    });
  }
  return { status: "exhausted", previousRoleInstanceId: roleInstanceId, replacementRoleInstance: null, handoffSummary };
}

async function checkClaudeStopFailureSignal(
  deps: VerificationFailoverDeps,
  rec: StoredRoleInstanceRecord,
): Promise<boolean> {
  if (rec.stopFailureFilePath === null) return false;
  if (rec.stagedLocation === "local") {
    return readStopFailureSignalFile(rec.stopFailureFilePath)?.isQuotaExhausted === true;
  }
  const text = await readAuxiliaryFileForRecord(deps, rec, rec.stopFailureFilePath);
  if (text === null) return false;
  if (text.includes("\t1\t")) return true;
  const parsed = await parseStopFailureStdin(text, deps.now().toISOString());
  return parsed?.isQuotaExhausted === true;
}

export async function detectRoleQuotaExhausted(
  deps: VerificationFailoverDeps,
  roleInstanceId: RoleInstanceId,
): Promise<boolean> {
  const rec = deps.store.roleRuntime.getRoleInstance(roleInstanceId);
  if (rec === null) return false;
  const r = rec.roleInstance;
  if (r.provider === "claude_code" && (await checkClaudeStopFailureSignal(deps, rec))) return true;
  if (r.provider === "agy" && rec.logFilePath !== null) {
    const logText = await readAuxiliaryFileForRecord(deps, rec, rec.logFilePath);
    if (logText !== null && detectAgyLogQuotaExhausted(logText)) return true;
  }
  const transcript = await readTranscriptForRecord(deps, rec, "tail");
  return transcript !== null && inspectRoleTranscriptText(r.provider, transcript).quotaExhaustedSignal;
}
