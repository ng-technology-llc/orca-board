import { ROLE_KINDS, parseJson } from "@orca-board/contract";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import {
  DEFAULT_COMMON_RULES,
  DEFAULT_ROLE_CHARTERS,
  MAX_CHARTER_LINES,
  buildRoleAgentName,
  hasEmbeddedAgyEffortTier,
  renderRoleLaunchAssets,
  validateCharterText,
} from "./index.ts";

const SettingsDocSchema = z.record(z.string(), z.unknown());

describe("packages/charters validation and Claude rendering", () => {
  it("validates all built-in role charters within the 150-line limit without placeholders", () => {
    expect(validateCharterText("planner", DEFAULT_COMMON_RULES)).toBeNull();
    for (const role of ROLE_KINDS) {
      expect(validateCharterText(role, DEFAULT_ROLE_CHARTERS[role])).toBeNull();
    }
    const tooLong = Array<string>(MAX_CHARTER_LINES + 1).fill("line").join("\n");
    expect(validateCharterText("worker", tooLong)?.reason).toContain("150");
    expect(validateCharterText("worker", "Finish {{placeholder}}")?.reason).toContain("placeholder");
  });

  it("renders Claude Code role definition with read-only tools for planner and CLI model/effort/settings", () => {
    const assets = renderRoleLaunchAssets({
      provider: "claude_code",
      role: "planner",
      model: "claude-opus-5-5",
      effort: "high",
      roleDirPath: "/private/orca-role-1",
      settingsFilePath: "/private/orca-role-1/settings.json",
      cwd: "/workspace/repo",
    });
    expect(assets.agentName).toBe(buildRoleAgentName("planner"));
    expect(assets.files[0]?.relativePath).toBe(".claude/agents/orca-planner.md");
    expect(assets.files[0]?.content).toContain("disallowedTools:");
    expect(assets.files[0]?.content).toContain("# Planner Charter");
    expect(assets.cliArgs).toContain("--effort");
    expect(assets.cliArgs).toContain("--permission-mode");
    expect(assets.providerEnv).toEqual({
      DISABLE_TELEMETRY: "1",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    });
    const settings = parseJson(assets.settingsJson, SettingsDocSchema);
    expect(settings["permissions"]).toEqual({
      allow: ["Read", "Glob", "Grep", "Bash(orca *)"],
      deny: ["Edit", "Write", "NotebookEdit"],
    });
  });
});

describe("packages/charters agy rendering", () => {
  it("omits --effort for tiered agy labels and never emits enableTelemetry", () => {
    expect(hasEmbeddedAgyEffortTier("Gemini 4 Neon (High)")).toBe(true);
    expect(hasEmbeddedAgyEffortTier("gemini-4-neon-low")).toBe(true);
    expect(hasEmbeddedAgyEffortTier("Gemini 4 Neon")).toBe(false);

    const assets = renderRoleLaunchAssets({
      provider: "agy",
      role: "worker",
      model: "Gemini 4 Neon (High)",
      effort: "high",
      roleDirPath: "/private/zzzz-orca-role-1",
      settingsFilePath: "/private/zzzz-orca-role-1/settings.json",
      cwd: "/workspace/repo",
      logFilePath: "/private/zzzz-orca-role-1/agy.log",
    });
    expect(assets.files[0]?.relativePath).toBe(".agents/agents/orca-worker/agent.md");
    expect(assets.cliArgs).not.toContain("--effort");
    expect(assets.cliArgs).toContain("--log-file");
    expect(assets.settingsJson).not.toContain("enableTelemetry");
    const settings = parseJson(assets.settingsJson, SettingsDocSchema);
    expect(settings["trustedWorkspaces"]).toEqual(["/workspace/repo"]);
    expect(settings["toolPermission"]).toBe("auto");
    expect(assets.providerEnv).toEqual({});
  });

  it("passes --effort to agy only when model label has no embedded tier", () => {
    const assets = renderRoleLaunchAssets({
      provider: "agy",
      role: "auditor",
      model: "Gemini 4 Carbon",
      effort: "high",
      roleDirPath: "/private/zzzz-orca-role-2",
      settingsFilePath: "/private/zzzz-orca-role-2/settings.json",
      cwd: "/workspace/repo",
    });
    expect(assets.cliArgs).toContain("--effort");
    expect(assets.cliArgs).toContain("high");
    const settings = parseJson(assets.settingsJson, SettingsDocSchema);
    expect(settings["toolPermission"]).toBe("request-review");
  });
});

describe("renderRoleLaunchAssets verifier tool permissions", () => {
  it("allows verifier to write acceptance tests in unattended agy and claude modes while denying git push", () => {
    const agyVerifier = renderRoleLaunchAssets({
      provider: "agy",
      role: "verifier",
      model: "Gemini 4 Carbon (High)",
      roleDirPath: "/private/zzzz-orca-role-3",
      settingsFilePath: "/private/zzzz-orca-role-3/settings.json",
      cwd: "/workspace/repo",
    });
    const agySettings = parseJson(agyVerifier.settingsJson, SettingsDocSchema);
    const agyPerms = agySettings["permissions"];
    expect(agyPerms).toEqual({
      allow: [
        "write_file",
        "edit_file",
        "command(orca *)",
        "command(pnpm test*)",
        "command(pnpm run test*)",
      ],
      deny: ["command(git push*)"],
    });
    expect(agySettings["toolPermission"]).toBe("request-review");

    const claudeVerifier = renderRoleLaunchAssets({
      provider: "claude_code",
      role: "verifier",
      model: "claude-opus-5-5",
      effort: "high",
      roleDirPath: "/private/orca-role-3",
      settingsFilePath: "/private/orca-role-3/settings.json",
      cwd: "/workspace/repo",
    });
    const claudeSettings = parseJson(claudeVerifier.settingsJson, SettingsDocSchema);
    expect(claudeSettings["permissions"]).toEqual({
      allow: [
        "Read",
        "Glob",
        "Grep",
        "Edit",
        "Write",
        "Bash(orca *)",
        "Bash(pnpm test*)",
        "Bash(pnpm run test*)",
      ],
      deny: ["Bash(git push*)"],
    });
  });
});
