import type { HubSectionConfig } from "../../../adapters/config-schema.ts";
import type {
  HubStoragePort,
  StoredFastLaneTask,
  StoredSubTask,
} from "../../../adapters/sqlite-hub-types.ts";
import { verifyChecksAndRequired } from "../../front-gate/merge-gate/merge-gate-check-verifiers.ts";
import {
  readCheckRuns,
  readWorkflowRuns,
} from "../../front-gate/merge-gate/merge-gate-github-reader.ts";
import type { HubExecutorActionProvider } from "../executor/action-providers.ts";
import {
  appendFastLaneEvent,
  runInspectForMergeAction,
  type FastLaneExecContext,
} from "./fast-lane-inspect-exec.ts";
import { runExecuteRebaseMergeAction } from "./fast-lane-merge-exec.ts";
import type { FastLaneHubOptions } from "./fast-lane-types.ts";

const CI_POLL_INTERVAL_MS = 30_000;

async function runPollCiAction(
  ctx: FastLaneExecContext,
  st: StoredSubTask,
  repo: string,
): Promise<void> {
  if (st.prNumber === null || st.headSha === null) return;
  const prNumber = st.prNumber;
  const headSha = st.headSha;
  const nowDate = ctx.now();
  const scheduleNext = (): void => {
    ctx.hubStore.updateFastLaneTaskMeta({
      workGroupId: st.workGroupId, issueNumber: st.issueNumber,
      actionNextRetryAt: new Date(nowDate.getTime() + CI_POLL_INTERVAL_MS).toISOString(),
      updatedAt: nowDate.toISOString(),
    });
  };
  const checkRuns = await readCheckRuns(ctx.options.githubRunApi, repo, headSha);
  if (!checkRuns.ok) { scheduleNext(); return; }
  const workflowRuns = await readWorkflowRuns(ctx.options.githubRunApi, repo, headSha);
  if (!workflowRuns.ok) { scheduleNext(); return; }
  const verdict = verifyChecksAndRequired({
    checkRuns: checkRuns.data, workflowRuns: workflowRuns.data,
    requiredChecks: ctx.config.merge_gate_required_checks, expectedCommitSha: headSha,
  });
  if (verdict.ok || verdict.code === "check_not_success") {
    const triggerEvent = verdict.ok ? "ci_passed" : "ci_failed";
    appendFastLaneEvent({
      ctx, st, triggerEvent,
      eventId: `ci:${triggerEvent}:${st.workGroupId}:${String(st.issueNumber)}:${headSha}`,
      subjectKey: `${String(prNumber)}:${headSha}`,
      payload: { headSha, prNumber },
    });
    return;
  }
  scheduleNext();
}

interface ActionCandidate {
  readonly st: StoredSubTask;
  readonly task: StoredFastLaneTask;
  readonly dueIso: string;
}

function collectActionCandidates(
  hubStore: HubStoragePort,
  nowIso: string,
): readonly ActionCandidate[] {
  const candidates: ActionCandidate[] = [];
  for (const task of hubStore.listFastLaneTasks()) {
    const wg = hubStore.getWorkGroup(task.workGroupId);
    if (wg === null || wg.track !== "fast_track" || wg.queueHalted) continue;
    const st = hubStore.getSubTask(task.workGroupId, task.issueNumber);
    if (st === null || st.desiredAction === null) continue;
    if (st.desiredAction === "poll_ci" && st.state !== "awaiting_ci") continue;
    if (st.desiredAction === "inspect_for_merge" && st.state !== "awaiting_merge") continue;
    if (st.desiredAction === "execute_rebase_merge" && st.state !== "merging") continue;
    candidates.push({ st, task, dueIso: task.actionNextRetryAt ?? nowIso });
  }
  return candidates;
}

export function createFastLaneActionProvider(params: {
  readonly hubStore: HubStoragePort;
  readonly config: HubSectionConfig;
  readonly options: FastLaneHubOptions;
  readonly now: () => Date;
}): HubExecutorActionProvider {
  const execCtx: FastLaneExecContext = {
    hubStore: params.hubStore,
    config: params.config,
    options: params.options,
    now: params.now,
  };
  return {
    getEarliestDueIso(): string | null {
      const nowIso = params.now().toISOString();
      const candidates = collectActionCandidates(params.hubStore, nowIso);
      if (candidates.length === 0) return null;
      return candidates.reduce(
        (min, c) => (Date.parse(c.dueIso) < Date.parse(min) ? c.dueIso : min),
        candidates[0]?.dueIso ?? nowIso,
      );
    },
    async runDueActions(): Promise<void> {
      const nowDate = params.now();
      const nowMs = nowDate.getTime();
      const candidates = collectActionCandidates(params.hubStore, nowDate.toISOString());
      for (const { st, task, dueIso } of candidates) {
        if (Date.parse(dueIso) > nowMs) continue;
        const repo = params.options.resolveGithubRepo(st.projectId);
        if (repo === null) continue;
        if (st.desiredAction === "poll_ci") {
          await runPollCiAction(execCtx, st, repo);
        } else if (st.desiredAction === "inspect_for_merge") {
          await runInspectForMergeAction(execCtx, st, task, repo);
        } else if (st.desiredAction === "execute_rebase_merge") {
          await runExecuteRebaseMergeAction(execCtx, st, task, repo);
        }
      }
    },
  };
}
