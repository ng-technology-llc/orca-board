// #283 5a④：超预算停角色时，revokeCredentialsForAgent 与 interruptTerminal 必先于末次对话文件读取；
// 失控角色在文件读取重试期间额外获权调用 orca 的成功次数为 0。
// #283 5a④补（第 19 条）：首轮半途要停、file_path 还是空的角色，sessionLocator.locate 在撤凭证之后、interruptTerminal 之前被调一次；
// 停稳后读出的末轮 token 大于 0。
// 真后台进程内起；herdr、对话文件定位、对话文件读取都是记录调用先后的假实现。
// 每条外部调用发生的那一刻都查一下被盯的角色凭证还能不能用（live / revoked），据此判断「撤凭证」已先发生。
import { writeFileSync } from "node:fs";
import { AgentIdSchema, WorkGroupIdSchema, type AgentId, type WorkGroupId } from "@orca-board/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { sumTokenCursorTotals } from "../adapters/sqlite/sqlite-fast-lane-test-fixture.ts";
import { HELPER_PATH, IMPL_PATH, SEALED_TEST_CONTENT, SEALED_TEST_PATH } from "../service/front-gate/merge-gate/merge-gate-scenario-test-fixture.ts";
import { buildRoleSlotKey } from "../service/hub/index.ts";
import { ISSUE, PROJECT_ID, callProcedure, closeAllServers, roleToken, startFastLaneServer, type ServerEnv } from "./fast-lane-server.integration-helper.ts";
import { pollUntil, waitFor } from "./fast-lane-poll.integration-helper.ts";

let env: ServerEnv;
let wg: WorkGroupId;
let workerAgent: AgentId;
let traceMark = 0;
const retryWindowStatuses: number[] = [];

const TRANSCRIPT = [
  { type: "assistant", message: { id: "msg_fl283_1", role: "assistant", usage: { input_tokens: 1500, output_tokens: 300 } } },
  { type: "assistant", message: { id: "msg_fl283_2", role: "assistant", usage: { input_tokens: 900, output_tokens: 100 } } },
].map((l) => JSON.stringify(l)).join("\n").concat("\n");

beforeAll(async () => {
  env = await startFastLaneServer({ hubLines: ["auto_merge_enabled = false", "budget_limit_tokens = 1000"] });
  const started = await callProcedure(env, env.server.ownerToken, "workGroups.startFastLane", { projectId: PROJECT_ID, issueNumber: ISSUE, allowedPaths: [IMPL_PATH, SEALED_TEST_PATH, HELPER_PATH] });
  expect(started.status, JSON.stringify(started.body)).toBe(200);
  wg = z.object({ workGroupId: WorkGroupIdSchema }).parse(started.body).workGroupId;
  const staged = await callProcedure(env, roleToken(env, "verifier", wg), "roleReports.submit", {
    workGroupId: wg, issueNumber: ISSUE, kind: "acceptance_tests_staged", testFiles: [{ path: SEALED_TEST_PATH, content: SEALED_TEST_CONTENT }],
  });
  expect(staged.status, JSON.stringify(staged.body)).toBe(200);
  const slot = buildRoleSlotKey({ projectId: PROJECT_ID, workGroupId: wg, issueNumber: ISSUE, role: "worker" });
  await waitFor(() => (env.server.hubService.getRole(slot)?.agentId ?? null) !== null, "worker spawned by hub via real role runtime");
  workerAgent = AgentIdSchema.parse(env.server.hubService.getRole(slot)?.agentId);
  writeFileSync(env.transcriptPath, TRANSCRIPT, "utf8");
  env.watchedToken = roleToken(env, "worker", wg, workerAgent);
  env.failReadsRemaining = 2;
  env.onReadRetry = async () => {
    const token = env.watchedToken ?? "";
    retryWindowStatuses.push((await callProcedure(env, token, "roleReports.submit", { workGroupId: wg, issueNumber: ISSUE, kind: "worker_completed", prNumber: 7, commitSha: env.scenario.state.headSha, changedPaths: [IMPL_PATH], summary: "still running" })).status);
    retryWindowStatuses.push((await fetch(`${env.server.baseUrl}/api/agents`, { headers: { authorization: `Bearer ${token}` } })).status);
  };
  traceMark = env.trace.length;
  for (const layer of ["sub_task", "work_group"] as const) {
    await env.server.hubService.handleEvent({
      eventId: `budget:${layer}`, triggerEvent: "token_budget_exceeded", projectId: PROJECT_ID, workGroupId: wg, issueNumber: ISSUE,
      layer, subjectKey: `budget:${layer}`, payload: { usedTokens: 5000, budgetLimitTokens: 1000 },
    });
  }
  await waitFor(() => env.trace.slice(traceMark).some((t) => t.startsWith("stat:") || t.startsWith("read:")), "final transcript read after stop", 4_000);
});
afterAll(async () => { await closeAllServers(); });

const after = (): readonly string[] => env.trace.slice(traceMark);
const firstIndex = (prefix: string): number => after().findIndex((t) => t.startsWith(prefix));
const firstReadIndex = (): number => after().findIndex((t) => t.startsWith("read_fail:") || t.startsWith("stat:") || t.startsWith("read:"));

describe("#283 5a④ 先撤凭证、打断终端，再读末次文件", () => {
  it("#283 5a④ 超预算后小工单进 stopped_for_owner", () => {
    expect(env.server.hubService.getSubTask(wg, ISSUE)?.state).toBe("stopped_for_owner");
  });

  it("#283 5a④ interruptTerminal 发生时凭证已撤，且末次文件读取（含重试）全在 interruptTerminal 之后", () => {
    const interrupt = firstIndex("interrupt:");
    expect(interrupt, `应打断工人终端，实际调用顺序：${after().join(" → ")}`).toBeGreaterThanOrEqual(0);
    expect(after()[interrupt]).toBe("interrupt:revoked");
    expect(firstReadIndex()).toBeGreaterThan(interrupt);
  });

  it("#283 5a④ 文件读取重试期间，失控角色拿原凭证调 orca 成功 0 次", () => {
    expect(retryWindowStatuses.length, "前提：确实发生了读取重试").toBeGreaterThan(0);
    expect(retryWindowStatuses.filter((s) => s >= 200 && s < 300)).toEqual([]);
    expect(retryWindowStatuses.every((s) => s === 401 || s === 403)).toBe(true);
  });
});

describe("#283 5a④补 首轮半途停、file_path 还空着", () => {
  it("#283 5a④补 sessionLocator.locate 在撤凭证之后、interruptTerminal 之前恰好调一次", () => {
    const interrupt = firstIndex("interrupt:");
    const locatesBeforeInterrupt = after().slice(0, interrupt).filter((t) => t.startsWith("locate:"));
    expect(locatesBeforeInterrupt, `调用顺序：${after().join(" → ")}`).toEqual(["locate:revoked"]);
  });

  it("#283 5a④补 停稳后读出的末轮 token 大于 0", async () => {
    await pollUntil(() => sumTokenCursorTotals(env.server.config.paths.dbFile, wg) > 0, 2_000);
    expect(sumTokenCursorTotals(env.server.config.paths.dbFile, wg)).toBeGreaterThan(0);
  });
});
