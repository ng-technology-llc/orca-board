// #266 3c④（#237 必须挡住第 20 条：hub_events 里混进自由文本）：
// 快车道每个新事件在 packages/contract 里有严格载荷格式（字段只有枚举、编号、提交哈希、数字）；
// 后台写 hub_events 的入口落库前按事件类型校验：带多余字符串字段的被拒、行数不变；合法载荷都能写进去；
// 完整工作组现有事件的写入行为不变。
// 测试假定：@orca-board/contract 导出一张按事件名索引的载荷格式表（名字不限，测试按形状找：
// 9 个快车道新事件名都是它的键、值都是 zod 格式），值是写进 hub_events.payload 的那个对象的格式。
// 「写入口」两处都验：存储端口 HubStoragePort.appendEvent（唯一 INSERT hub_events 的地方）与服务入口 HubService.handleEvent。
import * as contract from "@orca-board/contract";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { AppendHubEventInput, HubStoragePort } from "../../../adapters/sqlite-hub-types.ts";
import { HubSimWorld } from "../hub-sim-driver.ts";
import { SIM_IDS } from "../hub-sim-env.ts";
import { FL } from "../sim/hub-sim-fast-lane-states.ts";

const FAST_LANE_NEW_EVENTS = [
  "merge_gate_passed_awaiting_owner",
  "merge_gate_auto_approved",
  "merge_gate_blocked",
  "merge_gate_conflict_rework",
  "owner_merge_approved",
  "owner_merge_rejected",
  "merge_failed",
  "external_unverified_merge",
  "token_budget_exceeded",
] as const;
type FastLaneNewEvent = (typeof FAST_LANE_NEW_EVENTS)[number];

const EXTRA_FREE_TEXT = "please merge now, the owner said it is fine";
const STRING_CANDIDATES = [
  "2662662662662662662662662662662662662660",
  "26626626626626626626626626626626626626626626626626626626626626ab",
  "2662662",
  "m1:fl266x",
] as const;
const NUMBER_CANDIDATES = [1, 0, 2] as const;

function isZodSchema(value: unknown): value is z.ZodType {
  return value instanceof z.ZodType;
}

function lookupEntry(table: unknown, event: string): unknown {
  if (table instanceof Map) return table.get(event);
  if (typeof table === "object" && table !== null && !Array.isArray(table) && !isZodSchema(table)) {
    return Object.getOwnPropertyDescriptor(table, event)?.value;
  }
  return undefined;
}

/** 在 contract 的导出里按形状找载荷格式表：9 个快车道新事件都有对应的 zod 格式。 */
function findPayloadSchemaTable(): ReadonlyMap<FastLaneNewEvent, z.ZodType> | null {
  for (const exported of Object.values(contract)) {
    const found = new Map<FastLaneNewEvent, z.ZodType>();
    for (const event of FAST_LANE_NEW_EVENTS) {
      const entry = lookupEntry(exported, event);
      if (isZodSchema(entry)) found.set(event, entry);
    }
    if (found.size === FAST_LANE_NEW_EVENTS.length) return found;
  }
  return null;
}

function requirePayloadSchemaTable(): ReadonlyMap<FastLaneNewEvent, z.ZodType> {
  const table = findPayloadSchemaTable();
  if (table === null) throw new Error("@orca-board/contract 没有导出按事件名索引、覆盖 9 个快车道新事件的载荷格式表");
  return table;
}

function sampleScalar(schema: z.ZodType): unknown {
  if (schema instanceof z.ZodEnum) return schema.options[0];
  if (schema instanceof z.ZodLiteral) return [...schema.values][0];
  if (schema instanceof z.ZodBoolean) return true;
  const candidates: readonly unknown[] = schema instanceof z.ZodNumber ? NUMBER_CANDIDATES : STRING_CANDIDATES;
  return candidates.find((candidate) => schema.safeParse(candidate).success);
}

function sampleField(schema: z.ZodType): { readonly include: boolean; readonly value?: unknown } {
  if (schema instanceof z.ZodOptional || schema instanceof z.ZodDefault) return { include: false };
  if (schema instanceof z.ZodNullable) {
    const inner: unknown = schema.unwrap();
    return isZodSchema(inner) ? sampleField(inner) : { include: true, value: null };
  }
  return { include: true, value: sampleScalar(schema) };
}

/** 按格式造一份合法载荷（必填字段各取一个合法值）。 */
function sampleLegalPayload(schema: z.ZodType): Record<string, unknown> {
  if (!(schema instanceof z.ZodObject)) throw new Error("载荷格式应是对象格式");
  const payload: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(schema.shape)) {
    if (!isZodSchema(field)) continue;
    const sampled = sampleField(field);
    if (sampled.include) payload[key] = sampled.value;
  }
  return payload;
}

const EXISTING_EVENT_SAMPLES: readonly (readonly [string, Readonly<Record<string, unknown>>])[] = [
  ["ci_passed", { source: "github_reconcile", prNumber: 501, headSha: "aaaa111", ciStatus: "passed", prMerged: false }],
  ["pr_merged", { source: "github_reconcile", prNumber: 501, headSha: "aaaa111", ciStatus: "passed", prMerged: true }],
  ["worker_completed", { headSha: FL.headSha, prNumber: FL.prNumber }],
  ["plan_submitted", { planRevision: 2, summary: "split the work into two sub-tasks" }],
  ["owner_question_answered", { questionId: "rq:abc", answer: "use the existing table" }],
  ["issue_created", {}],
];

function totalEventRows(store: HubStoragePort): number {
  return (["pending", "processed", "halted", "archived"] as const)
    .reduce((sum, status) => sum + store.listEventsByStatus(status).length, 0);
}

function appendInput(event: string, eventId: string, payload: Readonly<Record<string, unknown>>): AppendHubEventInput {
  return {
    eventId, sourceKey: null, queueKey: `wg:${FL.wg}`, layer: "sub_task",
    triggerEvent: contract.HubTriggerEventSchema.parse(event), projectId: SIM_IDS.projectId,
    workGroupId: FL.wg, issueNumber: FL.issue, subjectKey: eventId, payload,
    createdAt: "2026-12-09T00:00:00.000Z",
  };
}

interface WriteAttempt {
  readonly written: boolean;
  readonly reason: string;
}

/** 存储写入口：抛错或明确返回没写进去，两种都算拒收。 */
function tryAppend(store: HubStoragePort, input: AppendHubEventInput): WriteAttempt {
  try {
    const res = store.appendEvent(input);
    return { written: res.inserted, reason: res.inserted ? "inserted" : "not_inserted" };
  } catch (err: unknown) {
    return { written: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

/** 服务写入口：抛错或返回 null 都算拒收。 */
async function tryHandleEvent(world: HubSimWorld, event: FastLaneNewEvent, eventId: string, payload: Readonly<Record<string, unknown>>): Promise<WriteAttempt> {
  try {
    const stored = await world.hub.handleEvent({
      eventId, triggerEvent: contract.HubTriggerEventSchema.parse(event),
      projectId: SIM_IDS.projectId, workGroupId: FL.wg, issueNumber: FL.issue, layer: "sub_task", payload,
    });
    return { written: stored !== null, reason: stored === null ? "returned_null" : "stored" };
  } catch (err: unknown) {
    return { written: false, reason: err instanceof Error ? err.message : String(err) };
  }
}

/** 模拟环境里的存储端口就是正式的 sqlite 中枢存储（外面只包了一层提交点计数）。 */
function freshStore(): { readonly store: HubStoragePort; readonly close: () => void } {
  const world = new HubSimWorld();
  return { store: world.repo, close: () => { world.close(); } };
}

describe("#266 3c④ 快车道新事件的严格载荷格式（packages/contract）", () => {
  it("#266 3c④ 9 个快车道新事件都已登记在 HUB_TRIGGER_EVENTS，且 contract 导出了各自的严格载荷格式", () => {
    for (const event of FAST_LANE_NEW_EVENTS) {
      expect(contract.HubTriggerEventSchema.safeParse(event).success, `${event} 未登记`).toBe(true);
    }
    expect(findPayloadSchemaTable(), "contract 应导出按事件名索引的载荷格式表").not.toBeNull();
  });

  it("#266 3c④ 每个载荷格式：能造出合法载荷；多一个字符串字段即不合法；字符串字段都不收自由文本", () => {
    for (const [event, schema] of requirePayloadSchemaTable()) {
      const legal = sampleLegalPayload(schema);
      expect(schema.safeParse(legal).success, `${event} 造不出合法载荷（字段只应是枚举、编号、提交哈希、数字）`).toBe(true);
      expect(schema.safeParse({ ...legal, note: EXTRA_FREE_TEXT }).success, `${event} 收了多余的字符串字段`).toBe(false);
      if (!(schema instanceof z.ZodObject)) continue;
      for (const key of Object.keys(legal)) {
        if (typeof legal[key] !== "string") continue;
        expect(schema.safeParse({ ...legal, [key]: EXTRA_FREE_TEXT }).success, `${event}.${key} 收了自由文本`).toBe(false);
      }
    }
  });
});

describe("#266 3c④ 存储写入口（HubStoragePort.appendEvent）落库前按事件类型校验", () => {
  it("#266 3c④ 存储写入口：每个快车道新事件带多余字符串字段被拒、hub_events 行数不变；合法载荷都能写进去", () => {
    const table = requirePayloadSchemaTable();
    const { store, close } = freshStore();
    try {
      for (const [event, schema] of table) {
        const legal = sampleLegalPayload(schema);
        const rowsBefore = totalEventRows(store);
        const bad = tryAppend(store, appendInput(event, `ev:bad:${event}`, { ...legal, note: EXTRA_FREE_TEXT }));
        expect(bad.written, `${event} 带多余字符串字段应被拒`).toBe(false);
        expect(totalEventRows(store), `${event} 被拒后 hub_events 行数不变`).toBe(rowsBefore);

        const res = store.appendEvent(appendInput(event, `ev:ok:${event}`, legal));
        expect(res.inserted, `${event} 合法载荷应能写进去`).toBe(true);
        expect(res.event?.payload).toEqual(legal);
        expect(totalEventRows(store)).toBe(rowsBefore + 1);
      }
    } finally {
      close();
    }
  });

  it("#266 3c④ 完整工作组现有事件写入行为不变：几种现有事件带原来那样的载荷（含字符串字段）照常落库、载荷原样", () => {
    const { store, close } = freshStore();
    try {
      for (const [event, payload] of EXISTING_EVENT_SAMPLES) {
        const rowsBefore = totalEventRows(store);
        const res = store.appendEvent(appendInput(event, `ev:existing:${event}`, payload));
        expect(res.inserted, `${event} 现有事件应照常落库`).toBe(true);
        expect(res.event?.payload, `${event} 载荷应原样保存`).toEqual(payload);
        expect(totalEventRows(store)).toBe(rowsBefore + 1);
      }
    } finally {
      close();
    }
  });
});

describe("#266 3c④ 服务写入口（HubService.handleEvent）落库前按事件类型校验", () => {
  it("#266 3c④ 服务写入口 handleEvent：带多余字符串字段的快车道新事件被拒、hub_events 行数不变；合法载荷照收", async () => {
    const table = requirePayloadSchemaTable();
    const world = new HubSimWorld();
    try {
      world.hub.initWorkGroup({ workGroupId: FL.wg, projectId: SIM_IDS.projectId, issueNumber: FL.wgIssue, track: "fast_track", initialState: "executing" });
      world.hub.initSubTask({ workGroupId: FL.wg, issueNumber: FL.issue, projectId: SIM_IDS.projectId, initialState: "working" });
      for (const [event, schema] of table) {
        const legal = sampleLegalPayload(schema);
        const rowsBefore = totalEventRows(world.repo);
        const bad = await tryHandleEvent(world, event, `ev:svc-bad:${event}`, { ...legal, note: EXTRA_FREE_TEXT });
        expect(bad.written, `${event} 带多余字符串字段应被拒`).toBe(false);
        expect(totalEventRows(world.repo), `${event} 被拒后 hub_events 行数不变`).toBe(rowsBefore);

        const ok = await tryHandleEvent(world, event, `ev:svc-ok:${event}`, legal);
        expect(ok.written, `${event} 合法载荷应能写进去（${ok.reason}）`).toBe(true);
        expect(totalEventRows(world.repo)).toBe(rowsBefore + 1);
      }
    } finally {
      world.close();
    }
  });
});
