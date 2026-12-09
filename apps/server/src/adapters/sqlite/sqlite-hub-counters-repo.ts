import type { DatabaseSync } from "node:sqlite";
import type { WakeRuleId } from "@orca-board/contract";
import { z } from "zod";
import { FullRuleCounterRowSchema, RuleCounterRowSchema } from "../sqlite-hub-mappers.ts";

export const MIGRATION_V13_HUB_COUNTER_GROUPS_SQL = `
  CREATE TABLE hub_counter_groups (
    scope_key TEXT NOT NULL,
    group_key TEXT NOT NULL,
    trigger_count INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (scope_key, group_key)
  ) STRICT;
`;

const FullCounterGroupRowSchema = z.object({
  scope_key: z.string(),
  group_key: z.string().min(1),
  trigger_count: z.number().int().nonnegative(),
});

const UPSERT_RULE_COUNTER_SQL = `INSERT INTO hub_rule_counters (scope_key, rule_id, trigger_count, updated_at)
VALUES (?, ?, 1, ?)
ON CONFLICT(scope_key, rule_id) DO UPDATE SET
  trigger_count = hub_rule_counters.trigger_count + 1,
  updated_at = excluded.updated_at`;

const UPSERT_COUNTER_GROUP_SQL = `INSERT INTO hub_counter_groups (scope_key, group_key, trigger_count, updated_at)
VALUES (?, ?, 1, ?)
ON CONFLICT(scope_key, group_key) DO UPDATE SET
  trigger_count = hub_counter_groups.trigger_count + 1,
  updated_at = excluded.updated_at`;

export interface StoredCounterGroupEntry {
  readonly scopeKey: string;
  readonly groupKey: string;
  readonly triggerCount: number;
}

export class SqliteHubCountersRepo {
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
  }

  getRuleTriggerCount(scopeKey: string, ruleId: WakeRuleId): number {
    const row = this.db
      .prepare("SELECT trigger_count FROM hub_rule_counters WHERE scope_key = ? AND rule_id = ?")
      .get(scopeKey, ruleId);
    return row === undefined ? 0 : RuleCounterRowSchema.parse(row).trigger_count;
  }

  listRuleCounters(): readonly {
    readonly scopeKey: string;
    readonly ruleId: WakeRuleId;
    readonly triggerCount: number;
  }[] {
    return this.db
      .prepare("SELECT scope_key, rule_id, trigger_count FROM hub_rule_counters ORDER BY scope_key ASC, rule_id ASC")
      .all()
      .map((raw) => {
        const parsed = FullRuleCounterRowSchema.parse(raw);
        return { scopeKey: parsed.scope_key, ruleId: parsed.rule_id, triggerCount: parsed.trigger_count };
      });
  }

  incrementRuleTriggerCount(scopeKey: string, ruleId: WakeRuleId, nowIso: string): number {
    this.db.prepare(UPSERT_RULE_COUNTER_SQL).run(scopeKey, ruleId, nowIso);
    return this.getRuleTriggerCount(scopeKey, ruleId);
  }

  getCounterGroupTriggerCount(scopeKey: string, groupKey: string): number {
    const row = this.db
      .prepare("SELECT trigger_count FROM hub_counter_groups WHERE scope_key = ? AND group_key = ?")
      .get(scopeKey, groupKey);
    return row === undefined ? 0 : RuleCounterRowSchema.parse(row).trigger_count;
  }

  listCounterGroupCounters(): readonly StoredCounterGroupEntry[] {
    return this.db
      .prepare("SELECT scope_key, group_key, trigger_count FROM hub_counter_groups ORDER BY scope_key ASC, group_key ASC")
      .all()
      .map((raw) => {
        const parsed = FullCounterGroupRowSchema.parse(raw);
        return { scopeKey: parsed.scope_key, groupKey: parsed.group_key, triggerCount: parsed.trigger_count };
      });
  }

  incrementCounterGroupTriggerCount(scopeKey: string, groupKey: string, nowIso: string): number {
    this.db.prepare(UPSERT_COUNTER_GROUP_SQL).run(scopeKey, groupKey, nowIso);
    return this.getCounterGroupTriggerCount(scopeKey, groupKey);
  }

  resetRuleTriggerCounts(scopeKey: string): void {
    this.db.prepare("DELETE FROM hub_rule_counters WHERE scope_key = ?").run(scopeKey);
    this.db.prepare("DELETE FROM hub_counter_groups WHERE scope_key = ?").run(scopeKey);
  }
}
