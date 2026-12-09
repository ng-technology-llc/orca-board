// #266 3c①：packages/contract 补齐快车道新状态、登记快车道新事件，中英双语词典都有这些状态的条目。
// 契约快照（docs/reference/openapi.json）与词典格式校验由 check:openapi / check:i18n 在 pnpm run check 里跑。
// 测试假定：词典键名不限，以状态名收尾（如 board.sub_task_state.merging 或 xxx_merging）；中文值含汉字，英文值不含汉字。
import { readdir, readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { HUB_TRIGGER_EVENTS, SUB_TASK_STATES, WORK_GROUP_STATES } from "../index.ts";

const NEW_WORK_GROUP_STATES = ["escalated", "stopped_for_owner"] as const;
const NEW_SUB_TASK_STATES = ["awaiting_owner_merge_approval", "merging", "escalated_to_full_track", "stopped_for_owner"] as const;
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
const ALL_NEW_STATES = [...new Set<string>([...NEW_WORK_GROUP_STATES, ...NEW_SUB_TASK_STATES])];

const HAN = /\p{Script=Han}/u;
const ENTRY = /^\s*"([A-Za-z0-9_.-]+)"\s*:\s*"((?:[^"\\]|\\.)*)"/gmu;
const I18N_ROOT = resolve(import.meta.dirname, "../../../i18n");

async function readDictionary(locale: "zh-CN" | "en"): Promise<ReadonlyMap<string, string>> {
  const dir = join(I18N_ROOT, locale);
  const files = (await readdir(dir)).filter((name) => name.endsWith(".ts") && name !== "index.ts");
  const entries = new Map<string, string>();
  for (const name of files) {
    const text = await readFile(join(dir, name), "utf8");
    for (const match of text.matchAll(ENTRY)) entries.set(match[1] ?? "", match[2] ?? "");
  }
  return entries;
}

function keysEndingWithState(dict: ReadonlyMap<string, string>, state: string): readonly string[] {
  const tail = new RegExp(`(?:^|[._])${state}$`, "u");
  return [...dict.keys()].filter((key) => tail.test(key));
}

describe("#266 3c① 契约补齐快车道新状态与新事件", () => {
  it("#266 3c① WORK_GROUP_STATES 含 escalated、stopped_for_owner；SUB_TASK_STATES 含 awaiting_owner_merge_approval、merging、escalated_to_full_track、stopped_for_owner；原有状态一个不少", () => {
    const wgStates: readonly string[] = WORK_GROUP_STATES;
    const stStates: readonly string[] = SUB_TASK_STATES;
    for (const state of NEW_WORK_GROUP_STATES) expect(wgStates, `工作组状态缺 ${state}`).toContain(state);
    for (const state of NEW_SUB_TASK_STATES) expect(stStates, `小工单状态缺 ${state}`).toContain(state);
    for (const state of ["awaiting_scope_lock", "executing", "completed", "disbanded", "halted"]) expect(wgStates).toContain(state);
    for (const state of ["awaiting_ci", "awaiting_merge", "merged", "rework_required", "halted", "cancelled"]) expect(stStates).toContain(state);
    expect(new Set(wgStates).size).toBe(wgStates.length);
    expect(new Set(stStates).size).toBe(stStates.length);
  });

  it("#266 3c① HUB_TRIGGER_EVENTS 登记了 9 个快车道新事件，原有事件一个不少", () => {
    const events: readonly string[] = HUB_TRIGGER_EVENTS;
    for (const event of FAST_LANE_NEW_EVENTS) expect(events, `未登记 ${event}`).toContain(event);
    for (const event of ["issue_created", "scope_lock_acquired", "worker_completed", "ci_passed", "pr_merged", "alarm_fact_check_stuck", "liaison_rotation_due"]) {
      expect(events).toContain(event);
    }
    expect(new Set(events).size).toBe(events.length);
  });
});

describe("#266 3c① 中英双语词典条目", () => {
  it("#266 3c① 每个快车道新状态在 zh-CN 与 en 词典里都有同名键的条目，中文值含汉字、英文值不含汉字", async () => {
    const [zh, en] = await Promise.all([readDictionary("zh-CN"), readDictionary("en")]);
    for (const state of ALL_NEW_STATES) {
      const zhKeys = keysEndingWithState(zh, state);
      expect(zhKeys.length, `zh-CN 词典缺状态 ${state} 的条目`).toBeGreaterThan(0);
      for (const key of zhKeys) {
        expect(en.has(key), `en 词典缺 ${key}`).toBe(true);
        expect(HAN.test(zh.get(key) ?? ""), `zh-CN ${key} 应是中文`).toBe(true);
        const enText = en.get(key) ?? "";
        expect(enText.trim().length, `en ${key} 不能为空`).toBeGreaterThan(0);
        expect(HAN.test(enText), `en ${key} 不应含汉字`).toBe(false);
      }
    }
  });
});
