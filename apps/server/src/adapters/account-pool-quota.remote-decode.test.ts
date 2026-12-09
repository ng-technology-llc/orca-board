// #180-1 acceptance, criterion 3: querying quota on a remote machine hands the quota parser decoded text.
// The fake execOnMachine builds its result with the shared fixture, which treats output the way real hc does.
import { expect, it, vi } from "vitest";
import { createAccountPoolQuotaAdapter, type LocalQuotaCommandRunner } from "./account-pool-quota.ts";
import { fakeHcExecResult } from "./herdr-exec-test-fixture.ts";
import type { HerdrClientPort } from "./herdr-types.ts";

const NOW_ISO = "2026-12-08T09:00:00.000Z";

const CSWAP_LIST_JSON = JSON.stringify({
  schemaVersion: 1,
  activeAccountNumber: 2,
  accounts: [
    {
      number: 1, active: false, disabled: false, usageStatus: "ok",
      usage: { fiveHour: { pct: 70, resetsAt: "2026-12-08T12:00:00Z" }, sevenDay: { pct: 35, resetsAt: "2026-12-13T00:00:00Z" } },
      usageAgeSeconds: 9,
    },
    {
      number: 2, active: true, disabled: false, usageStatus: "ok",
      usage: { fiveHour: { pct: 15, resetsAt: "2026-12-08T12:00:00Z" }, sevenDay: { pct: 60, resetsAt: "2026-12-13T00:00:00Z" } },
      usageAgeSeconds: 4,
    },
  ],
});

function fakeHerdrClient(execOnMachine: HerdrClientPort["execOnMachine"]): HerdrClientPort {
  return {
    start: () => Promise.resolve(),
    listTerminals: () => Promise.resolve({ terminals: [], hidden_finished: 0, machines: [] }),
    listMachines: () => Promise.resolve([]),
    execOnMachine,
    isConnected: () => true,
    close: () => Promise.resolve(),
  };
}

it("criterion 3: queryProviderQuota on a remote machine parses the quota JSON the remote command printed, with no probeError", async () => {
  const execOnMachine = vi.fn<HerdrClientPort["execOnMachine"]>(() => Promise.resolve(fakeHcExecResult({ stdout: `${CSWAP_LIST_JSON}\n` })));
  const remote = createAccountPoolQuotaAdapter({ herdrClient: fakeHerdrClient(execOnMachine), now: () => new Date(NOW_ISO) });

  const pool = await remote.queryProviderQuota({
    provider: "claude_code",
    quotaCommand: ["cswap", "list", "--json"],
    target: { machineName: "orca-ai", machineCode: "m2" },
    blacklistedSlots: new Set(),
  });

  expect(execOnMachine).toHaveBeenCalledTimes(1);
  expect(execOnMachine).toHaveBeenCalledWith(expect.objectContaining({ machineName: "orca-ai", argv: ["cswap", "list", "--json"] }));
  expect(pool.probeError).toBeNull();
  expect(pool.configured).toBe(true);
  expect(pool.activeAccountSlot).toBe(2);
  expect(pool.accounts.map((a) => a.accountSlot)).toEqual([1, 2]);
  expect(pool.accounts[1]?.windows).toEqual(
    expect.arrayContaining([expect.objectContaining({ usedPercent: 15 }), expect.objectContaining({ usedPercent: 60 })]),
  );

  // The same JSON printed by the same command on this machine must give the same pool.
  const localRunner = vi.fn<LocalQuotaCommandRunner>(() =>
    Promise.resolve({ code: 0, stdout: `${CSWAP_LIST_JSON}\n`, timedOut: false, notFound: false }),
  );
  const local = createAccountPoolQuotaAdapter({ localRunner, now: () => new Date(NOW_ISO) });
  const localPool = await local.queryProviderQuota({
    provider: "claude_code",
    quotaCommand: ["cswap", "list", "--json"],
    target: { machineName: null },
    blacklistedSlots: new Set(),
  });
  expect(localPool.probeError).toBeNull();
  expect(pool).toEqual(localPool);
});
