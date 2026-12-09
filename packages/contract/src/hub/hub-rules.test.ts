import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  HUB_TRIGGER_EVENTS,
  SEGMENT7_COMMON_SCHEMAS,
  WakeRuleSchema,
  WakeRuleTableSchema,
  listContractProcedures,
  segment7Contract,
  validateWakeRuleTable,
  type WakeRule,
} from "../index.ts";

const PLAN_RULE: WakeRule = {
  ruleId: "wr:plan",
  triggerEvent: "issue_created",
  fromState: "awaiting_plan",
  toState: "awaiting_blind_review",
  targetRole: "planner",
  coalesceKey: "work_group",
  promptTemplateKey: "wake_planner",
  maxTriggerCount: null,
  emitsEvents: ["plan_submitted"],
};

const REWORK_CAPPED_RULES: readonly WakeRule[] = [
  PLAN_RULE,
  {
    ruleId: "wr:blind",
    triggerEvent: "plan_submitted",
    fromState: "awaiting_blind_review",
    toState: "awaiting_plan",
    targetRole: "plan_reviewer",
    coalesceKey: "work_group",
    promptTemplateKey: "wake_plan_reviewer",
    maxTriggerCount: 3,
    emitsEvents: ["blind_review_changes_requested"],
  },
  {
    ruleId: "wr:replan",
    triggerEvent: "blind_review_changes_requested",
    fromState: "awaiting_plan",
    toState: "awaiting_blind_review",
    targetRole: "planner",
    coalesceKey: "work_group",
    promptTemplateKey: "wake_planner_revise",
    maxTriggerCount: null,
    emitsEvents: ["plan_submitted"],
  },
];

describe("Segment 7 hub wake-rule table and cycle-cap validation", () => {
  it("accepts registered events and cycles guarded by at least one positive integer maxTriggerCount", () => {
    expect(HUB_TRIGGER_EVENTS.length).toBeGreaterThanOrEqual(20);
    expect(WakeRuleTableSchema.safeParse(REWORK_CAPPED_RULES).success).toBe(true);
    expect(validateWakeRuleTable(REWORK_CAPPED_RULES)).toEqual([]);
  });

  it("rejects uncapped multi-hop cycles, uncapped self-loops, duplicate ruleIds, and unregistered events", () => {
    const uncappedCycle = REWORK_CAPPED_RULES.map((rule) => ({
      ...rule,
      maxTriggerCount: null,
    }));
    const cycleViolations = validateWakeRuleTable(uncappedCycle);
    expect(cycleViolations.some((v) => v.message.includes("uncapped directed cycle"))).toBe(true);

    const uncappedSelfLoop: readonly WakeRule[] = [
      {
        ruleId: "wr:self",
        triggerEvent: "verification_rejected",
        fromState: "executing",
        toState: "executing",
        targetRole: "worker",
        coalesceKey: "sub_task",
        promptTemplateKey: "wake_worker_rework",
        maxTriggerCount: null,
        emitsEvents: ["verification_rejected"],
      },
    ];
    expect(
      validateWakeRuleTable(uncappedSelfLoop).some((v) =>
        v.message.includes("uncapped directed cycle"),
      ),
    ).toBe(true);

    expect(
      validateWakeRuleTable([PLAN_RULE, PLAN_RULE]).some((v) =>
        v.message.includes("duplicate wake ruleId"),
      ),
    ).toBe(true);

    expect(
      WakeRuleSchema.safeParse({
        ...PLAN_RULE,
        triggerEvent: "unregistered_custom_event",
      }).success,
    ).toBe(false);

    expect(
      WakeRuleSchema.safeParse({
        ...PLAN_RULE,
        maxTriggerCount: 0,
      }).success,
    ).toBe(false);
  });
});

describe("Segment 7 JSON Schema / OpenAPI readiness", () => {
  it("converts every SEGMENT7_COMMON_SCHEMAS entry and every segment7Contract procedure schema to JSON Schema", () => {
    for (const [name, entry] of Object.entries(SEGMENT7_COMMON_SCHEMAS)) {
      const jsonSchema = z.toJSONSchema(entry.schema, { unrepresentable: "any" });
      expect(typeof jsonSchema, `common schema failed: ${name}`).toBe("object");
    }
    const procedureSchemas = listContractProcedures(segment7Contract).flatMap(
      (entry) => {
        const def = entry.procedure["~orpc"];
        const list: z.ZodType[] = [];
        if (def.inputSchema instanceof z.ZodType) {
          list.push(def.inputSchema);
        }
        if (def.outputSchema instanceof z.ZodType) {
          list.push(def.outputSchema);
        }
        return list;
      },
    );
    expect(procedureSchemas.length).toBeGreaterThanOrEqual(38);
    for (const schema of procedureSchemas) {
      expect(typeof z.toJSONSchema(schema, { unrepresentable: "any" })).toBe("object");
    }
  });
});
