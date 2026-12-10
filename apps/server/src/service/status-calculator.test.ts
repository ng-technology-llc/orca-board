import { expect, it } from "vitest";
import type { HerdrTerminal } from "../adapters/herdr-types.ts";
import { ORCA_NAME_LABEL } from "./board-helpers.ts";
import { extractPlainTerminalDisplayName, resolveAgentDisplayParts } from "./status-calculator.ts";

function makeTerminal(overrides: Partial<HerdrTerminal> = {}): HerdrTerminal {
  return {
    address: "t2",
    name: null,
    parent: null,
    labels: {},
    argv: ["claude"],
    cwd: "/workspace/demo-repo",
    state: "live",
    created_ms: 1_700_000_000_000,
    title: "",
    turn: 1,
    reported: true,
    status: null,
    ...overrides,
  };
}

it("resolveAgentDisplayParts uses four tiers: typed name, where label, non-address terminal name, folder name", () => {
  expect(resolveAgentDisplayParts(makeTerminal({
    name: "raw-name",
    labels: { where: "main / tab", [ORCA_NAME_LABEL]: "  custom title  " },
  }))).toEqual({ name: "custom title", customName: "custom title", defaultFolderName: null });

  expect(resolveAgentDisplayParts(makeTerminal({
    name: "t2",
    labels: { where: "修复登录页" },
  }))).toEqual({ name: "修复登录页", customName: null, defaultFolderName: null });
});

it("resolveAgentDisplayParts keeps a non-address terminal name as tier 3", () => {
  expect(resolveAgentDisplayParts(makeTerminal({ name: "raw-name" }))).toEqual({
    name: "raw-name", customName: null, defaultFolderName: null,
  });
});

it("resolveAgentDisplayParts never shows an address-like terminal name and returns the bare folder", () => {
  for (const name of ["t13p", "m1:t13", null]) {
    expect(resolveAgentDisplayParts(makeTerminal({
      address: "t13",
      name,
      cwd: "/home/alice/repo-beta",
    }), "/home/alice")).toEqual({
      name: "repo-beta",
      customName: null,
      defaultFolderName: "repo-beta",
    });
  }
});

it("extractPlainTerminalDisplayName keeps plain terminal names unchanged", () => {
  expect(extractPlainTerminalDisplayName(makeTerminal({ address: "t2", name: "   " }))).toBe("t2");
  expect(extractPlainTerminalDisplayName(makeTerminal({ address: "box2/t9", name: "shell" }))).toBe("shell");
});
