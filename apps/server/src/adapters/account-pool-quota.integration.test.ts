import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import {
  createAccountPoolQuotaAdapter,
  selectBestAccountSlot,
} from "./account-pool-quota.ts";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

function writeFakeExecutable(dir: string, name: string, scriptBody: string): string {
  const filePath = join(dir, name);
  writeFileSync(filePath, `#!/usr/bin/env bash\n${scriptBody}\n`, { encoding: "utf8", mode: 0o700 });
  chmodSync(filePath, 0o700);
  return filePath;
}

it("runs fake cswap and agy-swap subprocesses, normalizes JSON, and strips emails", async () => {
  const dir = mkdtempSync(join(tmpdir(), "orca-quota-int-"));
  tempDirs.push(dir);
  const fakeCswap = writeFakeExecutable(
    dir,
    "cswap",
    `cat << 'JSON'
{"schemaVersion":1,"activeAccountNumber":1,"accounts":[
  {"number":1,"email":"private1@example.com","active":true,"disabled":false,"usageStatus":"ok","usage":{"fiveHour":{"pct":90,"resetsAt":"2026-12-07T18:00:00Z"},"sevenDay":{"pct":20,"resetsAt":"2026-12-12T00:00:00Z"}}},
  {"number":2,"email":"private2@example.com","active":false,"disabled":false,"usageStatus":"ok","usage":{"fiveHour":{"pct":15,"resetsAt":"2026-12-07T18:00:00Z"},"sevenDay":{"pct":10,"resetsAt":"2026-12-12T00:00:00Z"}}}
]}
JSON`,
  );
  const fakeAgySwap = writeFakeExecutable(
    dir,
    "agy-swap",
    `cat << 'JSON'
{"schemaVersion":1,"activeAccountNumber":13,"accounts":[
  {"number":13,"email":"agy13@example.com","active":true,"disabled":false,"quarantined":false,"usageStatus":"ok","usage":{"gemini-5h":{"usedPct":70,"resetsAt":"2026-12-07T18:00:00Z"},"3p-5h":{"usedPct":10,"resetsAt":"2026-12-07T18:00:00Z"}}},
  {"number":14,"email":"agy14@example.com","active":false,"disabled":false,"quarantined":false,"usageStatus":"ok","usage":{"gemini-5h":{"usedPct":5,"resetsAt":"2026-12-07T18:00:00Z"},"3p-5h":{"usedPct":80,"resetsAt":"2026-12-07T18:00:00Z"}}}
]}
JSON`,
  );

  const adapter = createAccountPoolQuotaAdapter({ now: () => new Date("2026-12-07T15:00:00.000Z") });
  const cswapPool = await adapter.queryProviderQuota({
    provider: "claude_code", quotaCommand: [fakeCswap, "list", "--json"],
    target: { machineName: null }, blacklistedSlots: new Set(),
  });
  expect(cswapPool.probeError).toBeNull();
  expect(JSON.stringify(cswapPool)).not.toContain("private1@example.com");
  expect(selectBestAccountSlot({ pool: cswapPool, model: "claude-opus-5-5", nowMs: Date.parse("2026-12-07T15:00:00.000Z") })).toBe(2);

  const agyPool = await adapter.queryProviderQuota({
    provider: "agy", quotaCommand: [fakeAgySwap, "list", "--json"],
    target: { machineName: null }, blacklistedSlots: new Set(),
  });
  expect(agyPool.probeError).toBeNull();
  expect(JSON.stringify(agyPool)).not.toContain("agy13@example.com");
  expect(selectBestAccountSlot({ pool: agyPool, model: "Gemini 4 Neon (High)", nowMs: Date.parse("2026-12-07T15:00:00.000Z") })).toBe(14);
});

it("reports structured probeError codes for failing or invalid fake quota scripts", async () => {
  const dir = mkdtempSync(join(tmpdir(), "orca-quota-err-"));
  tempDirs.push(dir);
  const broken = writeFakeExecutable(dir, "cswap", "echo 'not-json' && exit 0");
  const failing = writeFakeExecutable(dir, "agy-swap", "echo 'secret stderr' >&2 && exit 2");
  const adapter = createAccountPoolQuotaAdapter({ now: () => new Date("2026-12-07T15:00:00.000Z") });

  const invalidJson = await adapter.queryProviderQuota({
    provider: "claude_code", quotaCommand: [broken, "list", "--json"],
    target: { machineName: null }, blacklistedSlots: new Set(),
  });
  expect(invalidJson.probeError).toBe("invalid_json");

  const failed = await adapter.queryProviderQuota({
    provider: "agy", quotaCommand: [failing, "list", "--json"],
    target: { machineName: null }, blacklistedSlots: new Set(),
  });
  expect(failed.probeError).toBe("command_failed");
  expect(JSON.stringify(failed)).not.toContain("secret stderr");
});
