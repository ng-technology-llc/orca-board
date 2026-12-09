import type {
  DecideMergeInput,
  DecideMergeOutput,
  Identity,
  StartFastLaneInput,
  StartFastLaneOutput,
  SubmitRoleReportInput,
  SubmitRoleReportOutput,
} from "@orca-board/contract";
import type { HubStoragePort } from "../../../adapters/sqlite-hub-types.ts";
import type { HubExecutorActionProvider } from "../executor/action-providers.ts";
import type {
  HubRuleAppliedCallback,
  HubRuleAppliedEvent,
  HubTransitionRule,
} from "../hub-types.ts";
import { createFastLaneActionProvider } from "./fast-lane-action-provider.ts";
import {
  executeDecideMerge,
  executeStartFastLane,
  executeSubmitRoleReport,
} from "./fast-lane-commands.ts";
import { buildFastLaneRules } from "./fast-lane-rules.ts";
import {
  FastLaneCommandError,
  parseFastLaneHubConfig,
  type FastLaneHubOptions,
} from "./fast-lane-types.ts";

export interface FastLaneHubMethods {
  startFastLane(caller: Identity, input: StartFastLaneInput): Promise<StartFastLaneOutput>;
  submitRoleReport(caller: Identity, input: SubmitRoleReportInput): Promise<SubmitRoleReportOutput>;
  decideMerge(caller: Identity, input: DecideMergeInput): Promise<DecideMergeOutput>;
}

export interface FastLaneHubWiring {
  readonly rules: readonly HubTransitionRule[];
  readonly actionProviders: readonly HubExecutorActionProvider[];
  readonly onRuleAppliedInTx: HubRuleAppliedCallback | undefined;
  readonly autoMergeEnabled: boolean;
  readonly methods: FastLaneHubMethods;
}

function handleFastLaneRuleAppliedInTx(
  hubStore: HubStoragePort,
  event: HubRuleAppliedEvent,
  nowIso: string,
): void {
  if (event.layer !== "sub_task" || event.workGroupId === null || event.issueNumber === null) return;
  const wg = hubStore.getWorkGroup(event.workGroupId);
  if (wg === null || wg.track !== "fast_track") return;
  const st = hubStore.getSubTask(event.workGroupId, event.issueNumber);
  if (st === null) return;
  const pinSha = event.triggerEvent === "ci_passed" && event.toState === "awaiting_verification"
    ? st.headSha
    : undefined;
  hubStore.updateFastLaneTaskMeta({
    workGroupId: event.workGroupId,
    issueNumber: event.issueNumber,
    ...(pinSha !== undefined ? { pinnedVerifySha: pinSha } : {}),
    ...(event.fromState !== event.toState ? { actionRetryCount: 0, actionNextRetryAt: null } : {}),
    updatedAt: nowIso,
  });
  if (
    event.fromState === "merging" &&
    event.toState === "rework_required" &&
    wg.budgetLimitTokens !== null
  ) {
    const usedTokens = hubStore.getWorkGroupTotalTokens(event.workGroupId);
    if (usedTokens > wg.budgetLimitTokens) {
      const eventId = `budget:post-merge-rework:${event.workGroupId}:${String(event.issueNumber)}:${String(st.stateEpoch)}`;
      hubStore.appendEvent({
        eventId,
        sourceKey: eventId,
        queueKey: `wg:${event.workGroupId}`,
        layer: "sub_task",
        triggerEvent: "token_budget_exceeded",
        projectId: event.projectId,
        workGroupId: event.workGroupId,
        issueNumber: event.issueNumber,
        subjectKey: eventId,
        payload: { usedTokens, budgetLimitTokens: wg.budgetLimitTokens },
        createdAt: nowIso,
      });
    }
  }
}

export function buildFastLaneHubWiring(params: {
  readonly hubStore: HubStoragePort;
  readonly baseRules: readonly HubTransitionRule[];
  readonly customRulesProvided: boolean;
  readonly baseActionProviders: readonly HubExecutorActionProvider[];
  readonly baseOnRuleAppliedInTx: HubRuleAppliedCallback | undefined;
  readonly fastLane: FastLaneHubOptions | undefined;
  readonly now: () => Date;
  readonly processSyncAndSchedule: () => Promise<void>;
}): FastLaneHubWiring {
  if (params.fastLane === undefined) {
    const notConfigured = (): Promise<never> =>
      Promise.reject(new FastLaneCommandError("CONFLICT", "Fast lane is not configured on this HubService"));
    return {
      rules: params.baseRules,
      actionProviders: params.baseActionProviders,
      onRuleAppliedInTx: params.baseOnRuleAppliedInTx,
      autoMergeEnabled: false,
      methods: {
        startFastLane: notConfigured,
        submitRoleReport: notConfigured,
        decideMerge: notConfigured,
      },
    };
  }
  const config = parseFastLaneHubConfig(params.fastLane.hubConfig);
  const rules = params.customRulesProvided
    ? params.baseRules
    : [...params.baseRules, ...buildFastLaneRules({ maxReworkRounds: config.max_fast_track_rework_rounds })];
  const provider = createFastLaneActionProvider({
    hubStore: params.hubStore,
    config,
    options: params.fastLane,
    now: params.now,
  });
  const cmdCtx = {
    hubStore: params.hubStore,
    config,
    options: params.fastLane,
    now: params.now,
    processSyncAndSchedule: params.processSyncAndSchedule,
  };
  return {
    rules,
    actionProviders: [...params.baseActionProviders, provider],
    onRuleAppliedInTx: (ev) => {
      handleFastLaneRuleAppliedInTx(params.hubStore, ev, params.now().toISOString());
      params.baseOnRuleAppliedInTx?.(ev);
    },
    autoMergeEnabled: config.auto_merge_enabled,
    methods: {
      startFastLane: (caller, input) => executeStartFastLane(cmdCtx, caller, input),
      submitRoleReport: (caller, input) => executeSubmitRoleReport(cmdCtx, caller, input),
      decideMerge: (caller, input) => executeDecideMerge(cmdCtx, caller, input),
    },
  };
}
