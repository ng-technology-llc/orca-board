import { expect, it } from "vitest";
import { createSqliteStoreBundle } from "../../../adapters/sqlite-store-bundle.ts";
import { advanceStep7Escalation } from "./step7-escalation.ts";

const TS = "2026-12-07T18:00:00Z";

it("follows ADR 0009 Step 7 strictly: restart once -> invoke diagnostician -> escalate to owner", () => {
  const { store } = createSqliteStoreBundle({ dbFile: ":memory:", backupsDir: "/tmp/unused" });
  try {
    const first = advanceStep7Escalation({
      fastLaneStore: store.fastLane, workGroupId: "m1:wg-112", issueNumber: 112, reason: "stuck", nowIso: TS,
    });
    expect(first.action).toBe("restart_once");
    expect(first.state.restartAttempted).toBe(true);
    expect(first.state.diagnosticianInvoked).toBe(false);

    const second = advanceStep7Escalation({
      fastLaneStore: store.fastLane, workGroupId: "m1:wg-112", issueNumber: 112, reason: "stuck", nowIso: TS,
    });
    expect(second.action).toBe("invoke_diagnostician");
    expect(second.state.diagnosticianInvoked).toBe(true);
    expect(second.state.escalatedToOwner).toBe(false);

    const third = advanceStep7Escalation({
      fastLaneStore: store.fastLane, workGroupId: "m1:wg-112", issueNumber: 112, reason: "token_budget_exceeded", nowIso: TS,
    });
    expect(third.action).toBe("escalate_owner");
    expect(third.state.escalatedToOwner).toBe(true);
  } finally {
    store.close();
  }
});
