// #261（237-3b）验收：headSha 唯一写入源、已知事实按提交哈希分格、禁重放。
// 只看外面看得到的行为：处理事件之后子任务的状态/headSha/prNumber、hub_known_facts 里的行、叫醒记录。
// 测试假定：hub_known_facts 新增 commit_sha 列（主键 scope_key + fact_category + commit_sha，ADR 0023 第 3 节）。
import type { HubTriggerEvent } from "@orca-board/contract";
import { expect, it } from "vitest";
import { z } from "zod";
import type { HubTransitionRule } from "../hub-types.ts";
import { HubSimWorld } from "../hub-sim-driver.ts";
import { SIM_IDS } from "../hub-sim-env.ts";
import { SimulatedProcessKillError } from "../hub-sim-crash-store.ts";
import { DEFAULT_HUB_RULES } from "../hub-wake-rules.ts";

const PR = 501;
const WORKING_STATES: readonly string[] = ["working", "rework_required"];

const FactRowSchema = z.object({
  scope_key: z.string(),
  fact_category: z.string(),
  fact_event: z.string(),
  subject_key: z.string(),
  commit_sha: z.string(),
  payload_json: z.string(),
  observed_at: z.string(),
});
type FactRow = z.infer<typeof FactRowSchema>;

const SubTaskRowSchema = z.object({
  state: z.string(),
  head_sha: z.string().nullable(),
  pr_number: z.number().int().nullable(),
});

let eventCounter = 0;

async function send(world: HubSimWorld, triggerEvent: HubTriggerEvent, sha: string): Promise<void> {
  eventCounter += 1;
  await world.hub.handleEvent({
    eventId: `ev:261:${String(eventCounter)}`, layer: "sub_task", triggerEvent,
    projectId: SIM_IDS.projectId, workGroupId: SIM_IDS.wg1, issueNumber: 101,
    subjectKey: `${String(PR)}:${sha}`,
  });
}

function subTask(world: HubSimWorld): { state: string; headSha: string | null; prNumber: number | null } {
  const st = world.hub.getSubTask(SIM_IDS.wg1, 101);
  if (st === null) throw new Error("sub_task 101 missing");
  return { state: st.state, headSha: st.headSha, prNumber: st.prNumber };
}

function listFacts(world: HubSimWorld): FactRow[] {
  return world.db
    .prepare(
      "SELECT scope_key, fact_category, fact_event, subject_key, commit_sha, payload_json, observed_at FROM hub_known_facts ORDER BY scope_key, fact_category, commit_sha",
    )
    .all()
    .map((raw) => FactRowSchema.parse(raw));
}

function factsOfEvent(world: HubSimWorld, event: string): FactRow[] {
  return listFacts(world).filter((f) => f.fact_event === event);
}

function countFactsOfEvent(world: HubSimWorld, event: string): number {
  return z
    .object({ n: z.number().int() })
    .parse(world.db.prepare("SELECT COUNT(*) AS n FROM hub_known_facts WHERE fact_event = ?").get(event)).n;
}

function verifierWakes(world: HubSimWorld): number {
  return world.wakeAudit.filter((w) => w.role === "verifier").length;
}

async function withWorld(
  fn: (world: HubSimWorld) => Promise<void>,
  rules?: readonly HubTransitionRule[],
): Promise<void> {
  const world = new HubSimWorld(rules === undefined ? {} : { rules });
  try {
    await world.hub.start();
    await fn(world);
  } finally {
    world.close();
  }
}

// ---------------------------------------------------------------- 3b①

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Step { readonly event: HubTriggerEvent; readonly sha: string }

function shuffled(steps: readonly Step[], rnd: () => number): Step[] {
  const out = [...steps];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rnd() * (i + 1));
    const a = out[i];
    const b = out[j];
    if (a !== undefined && b !== undefined) { out[i] = b; out[j] = a; }
  }
  return out;
}

it("#261 3b① 50 组固定种子乱序投放：headSha 恒等于最后一次合法 worker_completed 的 SHA，旧 SHA 的 CI/合入事件改写 headSha 与覆写别的 SHA 已知事实 0 次", async () => {
  const rnd = mulberry32(0x2613b1);
  const base: Step[] = [];
  for (const sha of ["sha_A", "sha_B"]) {
    for (const event of ["worker_completed", "ci_passed", "ci_failed", "pr_merged"] as const) {
      base.push({ event, sha });
    }
  }
  let headShaRewrites = 0;
  let factOverwrites = 0;
  let oracleMismatches = 0;
  let legalWorkerCompletions = 0;

  for (let group = 0; group < 50; group += 1) {
    const extras: Step[] = [
      { event: "worker_completed", sha: rnd() < 0.5 ? "sha_A" : "sha_B" },
      { event: "worker_completed", sha: rnd() < 0.5 ? "sha_A" : "sha_B" },
    ];
    const steps = shuffled([...base, ...extras], rnd);
    await withWorld(async (world) => {
      let expected: string | null = null;
      for (const step of steps) {
        const before = subTask(world);
        const factsBefore = listFacts(world);
        const legal = step.event === "worker_completed" && WORKING_STATES.includes(before.state);
        if (legal) { expected = step.sha; legalWorkerCompletions += 1; }
        await send(world, step.event, step.sha);
        const after = subTask(world);
        if (after.headSha !== expected) oracleMismatches += 1;
        if (step.event !== "worker_completed" && after.headSha !== before.headSha) headShaRewrites += 1;
        if (step.event !== "worker_completed") {
          const others = (rows: FactRow[]): string => JSON.stringify(rows.filter((f) => f.commit_sha !== step.sha));
          if (others(listFacts(world)) !== others(factsBefore)) factOverwrites += 1;
        }
      }
    });
  }

  expect(legalWorkerCompletions).toBeGreaterThan(50);
  expect(headShaRewrites).toBe(0);
  expect(factOverwrites).toBe(0);
  expect(oracleMismatches).toBe(0);
});

it("#261 3b① 旧 SHA 的迟到 CI/合入事件不倒退 headSha、不覆写新 SHA 的已知事实，两个 SHA 的 CI 事实分格并存", async () => {
  await withWorld(async (world) => {
    await send(world, "worker_completed", "sha_A");
    expect(subTask(world)).toEqual({ state: "awaiting_ci", headSha: "sha_A", prNumber: PR });
    await send(world, "ci_failed", "sha_A");
    expect(subTask(world).state).toBe("rework_required");
    await send(world, "worker_completed", "sha_B");
    expect(subTask(world)).toEqual({ state: "awaiting_ci", headSha: "sha_B", prNumber: PR });
    await send(world, "ci_passed", "sha_B");
    expect(subTask(world)).toEqual({ state: "awaiting_verification", headSha: "sha_B", prNumber: PR });

    const ci = (): FactRow[] => listFacts(world).filter((f) => f.fact_event === "ci_passed" || f.fact_event === "ci_failed");
    expect(ci().map((f) => [f.commit_sha, f.fact_event]).sort()).toEqual([["sha_A", "ci_failed"], ["sha_B", "ci_passed"]]);
    const bRowBefore = JSON.stringify(ci().filter((f) => f.commit_sha === "sha_B"));

    await send(world, "ci_failed", "sha_A");
    await send(world, "ci_passed", "sha_A");
    await send(world, "pr_merged", "sha_A");
    expect(subTask(world)).toEqual({ state: "awaiting_verification", headSha: "sha_B", prNumber: PR });
    expect(JSON.stringify(ci().filter((f) => f.commit_sha === "sha_B"))).toBe(bRowBefore);
  });
});

it("#261 3b① 只有 worker_completed 写 headSha/prNumber：CI/合入事件单独到达不写，非合法工作态的 worker_completed 也不写", async () => {
  await withWorld(async (world) => {
    for (const event of ["ci_passed", "ci_failed", "pr_merged"] as const) {
      await send(world, event, "sha_A");
      expect(subTask(world).headSha).toBeNull();
      expect(subTask(world).prNumber).toBeNull();
    }
  });
  await withWorld(async (world) => {
    await send(world, "worker_completed", "sha_A");
    expect(subTask(world).state).toBe("awaiting_ci");
    await send(world, "worker_completed", "sha_B");
    expect(subTask(world)).toEqual({ state: "awaiting_ci", headSha: "sha_A", prNumber: PR });
  });
});

// ---------------------------------------------------------------- 3b②

it("#261 3b② ci_passed(sha_B) 先到、worker_completed(sha_B) 后到：落库后子任务立即推进到 ci_passed 目标态并叫醒验收一次", async () => {
  await withWorld(async (world) => {
    await send(world, "ci_passed", "sha_B");
    expect(subTask(world).state).toBe("working");
    expect(verifierWakes(world)).toBe(0);

    await send(world, "worker_completed", "sha_B");
    expect(subTask(world)).toEqual({ state: "awaiting_verification", headSha: "sha_B", prNumber: PR });
    expect(verifierWakes(world)).toBe(1);
  });
});

it("#261 3b② CI 先到时 worker_completed 之前 headSha/prNumber 不被 CI 事件写入（先到的 CI 只进已知事实）", async () => {
  await withWorld(async (world) => {
    await send(world, "ci_passed", "sha_B");
    expect(subTask(world).headSha).toBeNull();
    expect(subTask(world).prNumber).toBeNull();
    expect(factsOfEvent(world, "ci_passed").map((f) => f.commit_sha)).toEqual(["sha_B"]);
  });
});

it("#261 3b② 返工回合里 ci_passed(sha_B) 先到、worker_completed(sha_B) 后到，同样立即推进，headSha 全程不被 CI 写成 sha_B", async () => {
  await withWorld(async (world) => {
    await send(world, "worker_completed", "sha_A");
    await send(world, "ci_failed", "sha_A");
    expect(subTask(world).state).toBe("rework_required");
    await send(world, "ci_passed", "sha_B");
    expect(subTask(world)).toEqual({ state: "rework_required", headSha: "sha_A", prNumber: PR });

    await send(world, "worker_completed", "sha_B");
    expect(subTask(world)).toEqual({ state: "awaiting_verification", headSha: "sha_B", prNumber: PR });
  });
});

it("#261 3b② 先到的是旧 SHA 的 ci_passed(sha_A)：worker_completed(sha_B) 后不推进，等 sha_B 自己的 CI", async () => {
  await withWorld(async (world) => {
    await send(world, "ci_passed", "sha_A");
    await send(world, "worker_completed", "sha_B");
    expect(subTask(world)).toEqual({ state: "awaiting_ci", headSha: "sha_B", prNumber: PR });
    expect(verifierWakes(world)).toBe(0);
    await send(world, "ci_passed", "sha_B");
    expect(subTask(world).state).toBe("awaiting_verification");
  });
});

async function killWorkerCompletedAtCommit(killAt: number): Promise<{ killed: boolean; stuckHalfway: boolean; state: string }> {
  const world = new HubSimWorld();
  try {
    await world.hub.start();
    await send(world, "ci_passed", "sha_B");
    world.crashController.armAfterCommits(killAt);
    let killed = false;
    try {
      await send(world, "worker_completed", "sha_B");
      killed = world.crashController.consumeKillError() !== null;
    } catch (err: unknown) {
      if (!(err instanceof SimulatedProcessKillError)) throw err;
      world.crashController.consumeKillError();
      killed = true;
    }
    const row = SubTaskRowSchema.parse(
      world.db.prepare("SELECT state, head_sha, pr_number FROM hub_sub_tasks WHERE work_group_id = ? AND issue_number = 101").get(SIM_IDS.wg1),
    );
    return { killed, stuckHalfway: row.head_sha === "sha_B" && row.state !== "awaiting_verification", state: row.state };
  } finally {
    world.close();
  }
}

it("#261 3b② 推进与 headSha 同事务：worker_completed(sha_B) 在任意提交点被杀，库里都不会出现「headSha 已是 sha_B 但状态还没推进」", async () => {
  const results: Awaited<ReturnType<typeof killWorkerCompletedAtCommit>>[] = [];
  for (let killAt = 1; killAt <= 12; killAt += 1) {
    const r = await killWorkerCompletedAtCommit(killAt);
    results.push(r);
    if (!r.killed) break;
  }
  expect(results.some((r) => r.killed)).toBe(true);
  expect(results.filter((r) => r.stuckHalfway).length).toBe(0);
  const last = results[results.length - 1];
  expect(last?.killed).toBe(false);
  expect(last?.state).toBe("awaiting_verification");
});

// ---------------------------------------------------------------- 3b③
// 夹具规则表：把 verification_passed 的规则标成 recordAsKnownFact: false（3c 才会把
// merge_gate_passed_awaiting_owner 等登记进契约，本单用已登记的事件代替），再加一条夹具规则让合入前的子任务能退回返工。
const FIXTURE_RULES: readonly HubTransitionRule[] = [
  ...DEFAULT_HUB_RULES.map((r) => (r.ruleId === "wr:st-verify-passed" ? { ...r, recordAsKnownFact: false } : r)),
  {
    ruleId: "wr:fx-st-merge-back", layer: "sub_task", tracks: ["full"], fromState: "awaiting_merge",
    triggerEvent: "verification_rejected", toState: "rework_required", targetRole: null,
    promptTemplateKey: null, counterScope: "sub_task", maxTriggerCount: null,
  },
];

it("#261 3b③ 标了 recordAsKnownFact:false 的事件在 hub_known_facts 里行数为 0，状态往返一轮进入新 SHA 后自动重放 0 次", async () => {
  await withWorld(async (world) => {
    await send(world, "worker_completed", "sha_A");
    await send(world, "ci_passed", "sha_A");
    await send(world, "verification_passed", "sha_A");
    expect(subTask(world).state).toBe("awaiting_merge");
    expect(countFactsOfEvent(world, "verification_passed")).toBe(0);
    expect(countFactsOfEvent(world, "ci_passed")).toBeGreaterThan(0);

    await send(world, "verification_rejected", "sha_A");
    expect(subTask(world).state).toBe("rework_required");
    await send(world, "worker_completed", "sha_B");
    expect(subTask(world)).toEqual({ state: "awaiting_ci", headSha: "sha_B", prNumber: PR });
    await send(world, "ci_passed", "sha_B");
    expect(subTask(world)).toEqual({ state: "awaiting_verification", headSha: "sha_B", prNumber: PR });
    expect(countFactsOfEvent(world, "verification_passed")).toBe(0);
  }, FIXTURE_RULES);
});

it("#261 3b③ 标了 false 的事件早到（状态不匹配被忽略）后，状态进入匹配状态时不被自动重放；不标时（对照）照旧重放", async () => {
  const run = async (world: HubSimWorld): Promise<void> => {
    await send(world, "worker_completed", "sha_B");
    await send(world, "verification_passed", "sha_B");
    expect(subTask(world).state).toBe("awaiting_ci");
    await send(world, "ci_passed", "sha_B");
  };
  await withWorld(async (world) => {
    await run(world);
    expect(subTask(world).state).toBe("awaiting_verification");
    expect(countFactsOfEvent(world, "verification_passed")).toBe(0);
  }, FIXTURE_RULES);
  await withWorld(async (world) => {
    await run(world);
    expect(subTask(world).state).toBe("awaiting_merge");
    expect(countFactsOfEvent(world, "verification_passed")).toBe(1);
  });
});
