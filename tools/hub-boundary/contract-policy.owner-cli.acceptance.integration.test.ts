// #258 C④：RESERVED_AI_CALLABLE_PROCEDURES 里多了 workGroups.startFastLane，
// 这个接口还不存在时 check:hub-boundary 照旧全过；名单里别的条目不变。
import { describe, expect, it } from "vitest";
import {
  REGISTERED_AI_CALLABLE_PROCEDURES,
  RESERVED_AI_CALLABLE_PROCEDURES,
  checkContractAccessPolicy,
} from "./contract-policy.ts";

const EXISTING_RESERVED = [
  "frontGate.githubProxy",
  "frontGate.pushCode",
  "frontGate.researchProxy",
];

const EXISTING_REGISTERED = [
  "agents.list",
  "conversations.get",
  "conversations.getOutput",
  "conversations.listSessions",
  "liaison.deleteNote",
  "liaison.getDossier",
  "liaison.upsertNote",
  "panelReviews.get",
  "questions.cancel",
  "questions.register",
  "questions.wait",
  "roleQuestions.ask",
  "roleQuestions.list",
  "roleReports.list",
  "roleReports.submit",
  "roles.list",
  "workGroups.get",
  "workGroups.list",
  "workGroups.requestScopeChange",
];

describe("#258 C④ 预登记 workGroups.startFastLane", () => {
  it("#258 C④ 预登记名单恰好是原来三条加 workGroups.startFastLane，已登记名单不变", () => {
    expect([...RESERVED_AI_CALLABLE_PROCEDURES].sort()).toEqual(
      [...EXISTING_RESERVED, "workGroups.startFastLane"].sort(),
    );
    expect([...REGISTERED_AI_CALLABLE_PROCEDURES]).toEqual(EXISTING_REGISTERED);
  });

  it("#258 C④ 接口还不存在时契约权限检查照旧全过", () => {
    expect(RESERVED_AI_CALLABLE_PROCEDURES).toContain("workGroups.startFastLane");
    const result = checkContractAccessPolicy();
    expect(result.violations).toEqual([]);
    expect(result.ok).toBe(true);
  });
});
