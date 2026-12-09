// #283 5a⑫（接口接线）：进程内起真后台，走真鉴权中间件经 HTTP 走一遍：
// 交办人 / 对接角色 workGroups.startFastLane 开组 → 验收角色交测试 → 工人报 worker_completed → 验收角色报 verification_completed
// → 交办人 workGroups.decideMerge 同意；每步状态对。角色凭证调 decideMerge、expectedCommitSha 不等于当前提交、
// 小工单不在等点头，三种都拒（对上 5a③）。交办人凭证和角色凭证都由这个真后台发。
// #283 5a⑬（第 20 条）：走完后 hub_events.payload_json 的字符串字段只有枚举、编号、提交哈希；
// subject_key / event_id / source_key 也只由这些拼成，角色交上来的字符串一个都进不去（自报 subjectKey / 来源的直接拒收）；
// 交办人不同意时写的理由只进业务表。
import { WorkGroupIdSchema, parseJson, type WorkGroupId } from "@orca-board/contract";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { readHubEventIdentityRows } from "../adapters/sqlite/sqlite-fast-lane-test-fixture.ts";
import { fakeSha } from "../service/front-gate/merge-gate/merge-gate-fake-shapes-test-fixture.ts";
import { HELPER_PATH, IMPL_PATH, SEALED_TEST_CONTENT, SEALED_TEST_PATH, useCommitChain } from "../service/front-gate/merge-gate/merge-gate-scenario-test-fixture.ts";
import {
  ISSUE, PROJECT_ID, callProcedure, closeAllServers, recordScenarioCommits, roleToken, startFastLaneServer, type ServerEnv,
} from "./fast-lane-server.integration-helper.ts";
import { pollUntil, waitFor } from "./fast-lane-poll.integration-helper.ts";

const StartedSchema = z.object({ workGroupId: WorkGroupIdSchema });

const SUMMARY = "工人自由文本：改好了 widget，请看看";
const FEEDBACK = "验收自由文本：第二轮全部通过";
const OWNER_COMMENT = "交办人自由文本：先别合，等我看完";
const FORGED_SUBJECT = "forged-subject-from-role";
const ROLE_STRINGS = [SUMMARY, FEEDBACK, OWNER_COMMENT, FORGED_SUBJECT, SEALED_TEST_CONTENT, SEALED_TEST_PATH, IMPL_PATH];

let env: ServerEnv;
let wg: WorkGroupId;

beforeAll(async () => { env = await startFastLaneServer(); });
afterAll(async () => { await closeAllServers(); });

const ok = (status: number): boolean => status >= 200 && status < 300;
const stState = (): string => env.server.hubService.getSubTask(wg, ISSUE)?.state ?? "missing";
const headSha = (): string => env.scenario.state.headSha;
const owner = (): string => env.server.ownerToken;
const report = (role: "verifier" | "worker", input: Record<string, unknown>) =>
  callProcedure(env, roleToken(env, role, wg), "roleReports.submit", { workGroupId: wg, issueNumber: ISSUE, ...input });
const decide = (token: string, input: Record<string, unknown>) =>
  callProcedure(env, token, "workGroups.decideMerge", { workGroupId: wg, issueNumber: ISSUE, expectedCommitSha: headSha(), decision: "approve", ...input });

async function ciPassesAndVerifierApproves(): Promise<void> {
  if (!(await pollUntil(() => stState() !== "awaiting_ci", 1_000))) {
    // poll_ci 没在 1 秒内推进时，走中枢通用入口送 CI 结论（同提交哈希）。
    await env.server.hubService.handleEvent({
      eventId: `ci:${headSha()}`, triggerEvent: "ci_passed", projectId: PROJECT_ID, workGroupId: wg, issueNumber: ISSUE,
      layer: "sub_task", subjectKey: `7:${headSha()}`, payload: { headSha: headSha(), prNumber: 7 },
    });
  }
  await waitFor(() => stState() === "awaiting_verification", "awaiting_verification");
  const verified = await report("verifier", { kind: "verification_completed", commitSha: headSha(), verdict: "passed", feedback: FEEDBACK });
  expect(verified.status, JSON.stringify(verified.body)).toBe(200);
  await waitFor(() => stState() === "awaiting_owner_merge_approval", "合入门全过、等交办人点头");
}

describe("#283 5a⑫ 真后台 HTTP 走一遍快车道", () => {
  it("#283 5a⑫ 交办人 workGroups.startFastLane 开组 → 小工单 awaiting_acceptance_tests；对接角色也能开组", async () => {
    const res = await callProcedure(env, owner(), "workGroups.startFastLane", { projectId: PROJECT_ID, issueNumber: ISSUE, allowedPaths: [IMPL_PATH, SEALED_TEST_PATH, HELPER_PATH] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    wg = StartedSchema.parse(res.body).workGroupId;
    expect(env.server.hubService.getWorkGroup(wg)?.track).toBe("fast_track");
    expect(stState()).toBe("awaiting_acceptance_tests");
    const byLiaison = await callProcedure(env, roleToken(env, "liaison", null), "workGroups.startFastLane", { projectId: PROJECT_ID, issueNumber: ISSUE + 1, allowedPaths: ["docs/demo/liaison-started.md"] });
    expect(byLiaison.status, JSON.stringify(byLiaison.body)).toBe(200);
  });

  it("#283 5a⑫ 验收角色经 roleReports.submit 交测试全文 → working；自报 subjectKey / 来源的拒收（5a⑬）", async () => {
    const forged = await report("verifier", { kind: "acceptance_tests_staged", testFiles: [{ path: SEALED_TEST_PATH, content: SEALED_TEST_CONTENT }], subjectKey: FORGED_SUBJECT, sourceKey: FORGED_SUBJECT });
    expect(ok(forged.status)).toBe(false);
    expect(stState()).toBe("awaiting_acceptance_tests");
    const res = await report("verifier", { kind: "acceptance_tests_staged", testFiles: [{ path: SEALED_TEST_PATH, content: SEALED_TEST_CONTENT }] });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    await waitFor(() => stState() === "working", "working");
  });

  it("#283 5a③ 小工单不在等点头（working）时交办人点头 → 拒", async () => {
    expect(ok((await decide(owner(), {})).status)).toBe(false);
    expect(stState()).toBe("working");
  });

  it("#283 5a⑫ 工人报 worker_completed → 离开 working 进 CI 等待；CI 过后验收报 verification_completed → 等交办人点头", async () => {
    const res = await report("worker", { kind: "worker_completed", prNumber: 7, commitSha: headSha(), changedPaths: [IMPL_PATH, SEALED_TEST_PATH], summary: SUMMARY });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(["awaiting_ci", "awaiting_verification"]).toContain(stState());
    await ciPassesAndVerifierApproves();
  });

  it("#283 5a③ 角色凭证调 decideMerge → 401/403，状态不变", async () => {
    for (const role of ["verifier", "worker", "liaison"] as const) {
      const res = await decide(roleToken(env, role, role === "liaison" ? null : wg), {});
      expect([401, 403], `${role} 凭证`).toContain(res.status);
    }
    expect(stState()).toBe("awaiting_owner_merge_approval");
    expect(env.mergeCalls).toHaveLength(0);
  });

  it("#283 5a③ expectedCommitSha 不等于当前提交 → 拒，状态不变", async () => {
    expect(ok((await decide(owner(), { expectedCommitSha: fakeSha("not-the-head") })).status)).toBe(false);
    expect(stState()).toBe("awaiting_owner_merge_approval");
  });

  it("#283 5a⑬ 交办人不同意（带理由）→ 回返工；工人交新提交、重走 CI 与验收回到等点头", async () => {
    const rej = await decide(owner(), { decision: "reject", comment: OWNER_COMMENT });
    expect(rej.status, JSON.stringify(rej.body)).toBe(200);
    await waitFor(() => stState() === "rework_required", "rework_required");
    useCommitChain(env.scenario, 3);
    recordScenarioCommits(env);
    const res = await report("worker", { kind: "worker_completed", prNumber: 7, commitSha: headSha(), changedPaths: [IMPL_PATH], summary: SUMMARY });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    await ciPassesAndVerifierApproves();
  });

  it("#283 5a⑫ 交办人带当前 headSha 同意 → merging → merged，PUT /merge 恰好 1 次", async () => {
    const res = await decide(owner(), {});
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    await waitFor(() => stState() === "merged", "merged");
    expect(env.mergeCalls.map((c) => c.expectedHeadSha)).toEqual([headSha()]);
    expect(env.server.hubService.getWorkGroup(wg)?.state).toBe("disbanded");
  });
});

// 「枚举、编号、提交哈希」的字面形状：只由 [A-Za-z0-9_.-] 组成的段、用 : 或 | 拼接（含 UUID、snake_case 枚举、十六进制哈希、m1:wg01 这类编号），
// 另放行 ISO 时间戳和纯数字。有空格、斜杠路径、中文、标点的都算自由文本。
const TOKEN = /^[A-Za-z0-9_.-]+(?:[:|][A-Za-z0-9_.-]+)*$/u;
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/u;
const isStructured = (s: string): boolean => TOKEN.test(s) || ISO.test(s);

function stringLeaves(value: unknown, at: string, out: { at: string; value: string }[]): void {
  if (typeof value === "string") out.push({ at, value });
  else if (Array.isArray(value)) value.forEach((v, i) => { stringLeaves(v, `${at}[${String(i)}]`, out); });
  else if (typeof value === "object" && value !== null) for (const [k, v] of Object.entries(value)) stringLeaves(v, `${at}.${k}`, out);
}

describe("#283 5a⑬ hub_events 里没有自由文本", () => {
  it("#283 5a⑬ 这一趟的 hub_events：payload_json 字符串字段都是枚举 / 编号 / 提交哈希", () => {
    const rows = readHubEventIdentityRows(env.server.config.paths.dbFile, wg);
    expect(rows.length).toBeGreaterThan(5);
    const leaves: { at: string; value: string }[] = [];
    for (const row of rows) stringLeaves(parseJson(row.payload_json, z.unknown()), row.trigger_event, leaves);
    expect(leaves.filter((l) => !isStructured(l.value))).toEqual([]);
  });

  it("#283 5a⑬ subject_key / event_id / source_key 只由枚举、编号、哈希拼成，不含角色或交办人交上来的任何字符串", () => {
    const rows = readHubEventIdentityRows(env.server.config.paths.dbFile, wg);
    const cols = rows.flatMap((r) => [r.event_id, r.subject_key, r.source_key].filter((v): v is string => v !== null));
    expect(cols.filter((v) => !isStructured(v))).toEqual([]);
    const everything = rows.map((r) => `${r.event_id}\n${r.subject_key ?? ""}\n${r.source_key ?? ""}\n${r.payload_json}`).join("\n");
    for (const s of ROLE_STRINGS) expect(everything.includes(s), `hub_events 里出现了：${s.slice(0, 20)}`).toBe(false);
  });
});
