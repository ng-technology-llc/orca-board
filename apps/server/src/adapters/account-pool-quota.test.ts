import { expect, it, vi } from "vitest";
import {
  createAccountPoolQuotaAdapter,
  expandLaunchCommandTemplate,
  parseProviderQuotaJson,
  resolveQuotaPoolKindForModel,
  selectBestAccountSlot,
  type LocalQuotaCommandRunner,
} from "./account-pool-quota.ts";

const NOW_ISO = "2026-12-07T15:00:00.000Z";
const NOW_MS = Date.parse(NOW_ISO);

const SAMPLE_CSWAP_JSON = JSON.stringify({
  schemaVersion: 1,
  activeAccountNumber: 1,
  accounts: [
    {
      number: 1, email: "secret1@example.com", active: true, disabled: false, usageStatus: "ok",
      usage: { fiveHour: { pct: 85, resetsAt: "2026-12-07T18:00:00Z" }, sevenDay: { pct: 40, resetsAt: "2026-12-12T00:00:00Z" } },
      usageAgeSeconds: 12,
    },
    {
      number: 2, email: "secret2@example.com", active: false, disabled: false, usageStatus: "ok",
      usage: { fiveHour: { pct: 20, resetsAt: "2026-12-07T18:00:00Z" }, sevenDay: { pct: 30, resetsAt: "2026-12-12T00:00:00Z" } },
      usageAgeSeconds: 5,
    },
    {
      number: 3, email: "secret3@example.com", active: false, disabled: false, usageStatus: "ok",
      usage: { fiveHour: { pct: 5, resetsAt: "2026-12-07T18:00:00Z" }, sevenDay: { pct: 10, resetsAt: "2026-12-12T00:00:00Z" } },
    },
  ],
});

const SAMPLE_AGY_SWAP_JSON = JSON.stringify({
  schemaVersion: 1,
  activeAccountNumber: 13,
  accounts: [
    {
      number: 13, email: "agy13@example.com", active: true, disabled: false, quarantined: false, usageStatus: "limited",
      usage: {
        "gemini-5h": { usedPct: 100, resetsAt: "2026-12-07T17:00:00Z" },
        "gemini-weekly": { usedPct: 50, resetsAt: "2026-12-12T00:00:00Z" },
        "3p-5h": { usedPct: 10, resetsAt: "2026-12-07T17:00:00Z" },
        "3p-weekly": { usedPct: 20, resetsAt: "2026-12-12T00:00:00Z" },
      },
      limitedPools: { gemini: { until: "2026-12-07T17:00:00Z", reason: "Individual quota reached", firm: true } },
    },
    {
      number: 14, email: "agy14@example.com", active: false, disabled: false, quarantined: false, usageStatus: "ok",
      usage: {
        "gemini-5h": { usedPct: 25, resetsAt: "2026-12-07T17:00:00Z" },
        "gemini-weekly": { usedPct: 40, resetsAt: "2026-12-12T00:00:00Z" },
        "3p-5h": { usedPct: 90, resetsAt: "2026-12-07T17:00:00Z" },
      },
    },
  ],
});

it("normalizes cswap v1 JSON, strips emails, and picks the slot with highest remaining quota", () => {
  const pool = parseProviderQuotaJson({
    provider: "claude_code", rawStdout: SAMPLE_CSWAP_JSON,
    checkedAtIso: NOW_ISO, blacklistedSlots: new Set([3]),
  });
  expect(JSON.stringify(pool)).not.toContain("secret1@example.com");
  expect(pool.activeAccountSlot).toBe(1);
  expect(pool.accounts[2]?.blacklistedForFallback).toBe(true);
  expect(selectBestAccountSlot({ pool, model: "claude-opus-5-5", nowMs: NOW_MS })).toBe(2);
  expect(selectBestAccountSlot({ pool, model: "claude-opus-5-5", excludedSlots: new Set([2]), nowMs: NOW_MS })).toBe(1);
});

it("normalizes agy-swap v1 JSON across gemini and 3p pools and respects limitedPools", () => {
  const pool = parseProviderQuotaJson({
    provider: "agy", rawStdout: SAMPLE_AGY_SWAP_JSON,
    checkedAtIso: NOW_ISO, blacklistedSlots: new Set(),
  });
  expect(JSON.stringify(pool)).not.toContain("agy13@example.com");
  expect(resolveQuotaPoolKindForModel("agy", "Gemini 4 Neon (High)")).toBe("agy_gemini");
  expect(resolveQuotaPoolKindForModel("agy", "Claude Sonnet 4.6")).toBe("agy_third_party");
  expect(selectBestAccountSlot({ pool, model: "Gemini 4 Neon (High)", nowMs: NOW_MS })).toBe(14);
  expect(selectBestAccountSlot({ pool, model: "Claude Sonnet 4.6", nowMs: NOW_MS })).toBe(13);
});

it("maps probe failures and rejects unsafe non-readonly subcommands", async () => {
  const runner = vi.fn<LocalQuotaCommandRunner>();
  const adapter = createAccountPoolQuotaAdapter({ localRunner: runner, now: () => new Date(NOW_ISO) });

  const unconfigured = await adapter.queryProviderQuota({
    provider: "claude_code", quotaCommand: null, target: { machineName: null }, blacklistedSlots: new Set(),
  });
  expect(unconfigured.configured).toBe(false);
  expect(runner).not.toHaveBeenCalled();

  const unsafe = await adapter.queryProviderQuota({
    provider: "agy", quotaCommand: ["agy-swap", "run", "13", "--", "agy"],
    target: { machineName: null }, blacklistedSlots: new Set(),
  });
  expect(unsafe.probeError).toBe("command_failed");
  expect(runner).not.toHaveBeenCalled();

  runner.mockResolvedValueOnce({ code: null, stdout: "", timedOut: true, notFound: false });
  const timedOut = await adapter.queryProviderQuota({
    provider: "claude_code", quotaCommand: ["cswap", "list", "--json"],
    target: { machineName: null }, blacklistedSlots: new Set(),
  });
  expect(timedOut.probeError).toBe("timeout");

  const execOnMachine = vi.fn()
    .mockRejectedValueOnce(new Error("remote ssh channel dropped"))
    .mockRejectedValueOnce(new Error("remote exec timed out after 10s"));
  const remoteAdapter = createAccountPoolQuotaAdapter({
    herdrClient: {
      start: vi.fn(() => Promise.resolve()),
      close: vi.fn(() => Promise.resolve()),
      isConnected: () => true,
      listTerminals: vi.fn(() => Promise.resolve({ terminals: [], hidden_finished: 0, machines: [] })),
      listMachines: vi.fn(() => Promise.resolve([])),
      readTerminalScreen: vi.fn(() => Promise.resolve({ text: "", complete: true, how: "pty" })),
      putTerminalFile: vi.fn(() => Promise.resolve({ path: "", bytes: 0 })),
      execOnMachine,
    },
    now: () => new Date(NOW_ISO),
  });
  const remoteFailed = await remoteAdapter.queryProviderQuota({
    provider: "agy",
    quotaCommand: ["agy-swap", "list", "--json"],
    target: { machineName: "orca-ai", machineCode: "m2" },
    blacklistedSlots: new Set(),
  });
  expect(remoteFailed.probeError).toBe("command_failed");
  const remoteTimeout = await remoteAdapter.queryProviderQuota({
    provider: "agy",
    quotaCommand: ["agy-swap", "list", "--json"],
    target: { machineName: "orca-ai", machineCode: "m2" },
    blacklistedSlots: new Set(),
  });
  expect(remoteTimeout.probeError).toBe("timeout");
});

it("expands launch command templates with selected account slot", () => {
  expect(
    expandLaunchCommandTemplate(
      ["agy-swap", "run", "{slot}", "--no-failover", "--"],
      14,
      ["--model", "Gemini 4 Neon (High)"],
    ),
  ).toEqual(["agy-swap", "run", "14", "--no-failover", "--", "--model", "Gemini 4 Neon (High)"]);
  expect(
    expandLaunchCommandTemplate(["claude"], null, ["--model", "claude-opus-5-5"]),
  ).toEqual(["claude", "--model", "claude-opus-5-5"]);
});
