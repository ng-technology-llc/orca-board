import { describe, expect, it } from "vitest";
import { loadServerConfig } from "./config.ts";
import {
  checkProviderCapabilitiesForRole,
  doModelsMatch,
  listConfiguredRoleCapableProviders,
  normalizeModelSlug,
  resolveLiveRoleModelConfig,
  toContractModelName,
} from "./provider-capabilities.ts";

describe("provider capability table, live model table, and model slug matching", () => {
  it("allows claude_code and agy for all roles while rejecting codex and other with exact missing capability", () => {
    expect(checkProviderCapabilitiesForRole("claude_code", "liaison")).toEqual({ ok: true });
    expect(checkProviderCapabilitiesForRole("agy", "liaison")).toEqual({ ok: true });
    expect(checkProviderCapabilitiesForRole("agy", "planner")).toEqual({ ok: true });
    expect(checkProviderCapabilitiesForRole("codex", "worker")).toEqual({
      ok: false,
      missingCapability: "role_agent_file",
    });
    expect(checkProviderCapabilitiesForRole("other", "auditor")).toEqual({
      ok: false,
      missingCapability: "role_agent_file",
    });
  });

  it("merges starter ADR 0009 model table with live TOML overrides and provider commands", () => {
    const config = loadServerConfig({
      env: { ORCA_HOME: "/tmp/orca-cap-test" },
      readFileText: () =>
        [
          "[providers.agy]",
          'launch_command = ["agy-swap", "run", "{slot}", "--no-failover", "--"]',
          'quota_command = ["agy-swap", "list", "--json"]',
          "[providers.claude_code]",
          "enabled = false",
          "[[models]]",
          'role = "liaison"',
          'provider = "agy"',
          'model = "Gemini 4 Carbon (High)"',
          "max_concurrent = 1",
        ].join("\n"),
    });

    expect(listConfiguredRoleCapableProviders(config)).toEqual(["agy"]);

    const liaison = resolveLiveRoleModelConfig("liaison", config);
    expect(liaison.provider).toBe("agy");
    expect(liaison.model).toBe("Gemini 4 Carbon (High)");
    expect(liaison.launchCommand).toEqual([
      "agy-swap",
      "run",
      "{slot}",
      "--no-failover",
      "--",
    ]);
    expect(liaison.quotaCommand).toEqual(["agy-swap", "list", "--json"]);

    const worker = resolveLiveRoleModelConfig("worker", config);
    expect(worker.provider).toBe("agy");
    expect(worker.maxConcurrent).toBe(3);
  });
});

describe("provider model normalization and matching", () => {
  it("normalizes agy display labels and effort tiers to transcript slugs and catches silent fallback", () => {
    expect(normalizeModelSlug("Gemini 4 Neon (High)")).toBe("gemini-4-neon-high");
    expect(toContractModelName("Gemini 4 Carbon (High)")).toBe("gemini-4-carbon-high");
    expect(doModelsMatch("agy", "Gemini 4 Neon (High)", "gemini-4-neon-high")).toBe(true);
    expect(doModelsMatch("agy", "Gemini 4 Carbon", "gemini-4-carbon-high")).toBe(true);
    expect(doModelsMatch("agy", "Gemini 4 Carbon", "gemini-4-carbon-high", "high")).toBe(true);
    expect(doModelsMatch("agy", "Gemini 4 Carbon", "gemini-4-carbon-low", "high")).toBe(false);
    expect(doModelsMatch("agy", "Gemini 4 Carbon", "gemini-4-neon-high")).toBe(false);
    expect(doModelsMatch("agy", "Claude Sonnet 4.6", "gemini-4-neon-high")).toBe(false);
    expect(doModelsMatch("agy", "Gemini 4 Neon (High)", "gemini-4-neon-low")).toBe(false);
    expect(doModelsMatch("claude_code", "claude-opus-5-5", "claude-opus-5-5-20261101")).toBe(true);
    expect(doModelsMatch("claude_code", "claude-opus-5-5", "claude-haiku-4-5")).toBe(false);
  });
});
