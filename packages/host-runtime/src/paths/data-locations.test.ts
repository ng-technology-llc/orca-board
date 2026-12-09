import { userInfo } from "node:os";
import { resolve } from "node:path";
import { expect, it } from "vitest";
import {
  DEFAULT_SERVER_PORT,
  deriveIsolatedPort,
  normalizeOrcaHome,
  resolveAccountConfigDir,
  resolveEffectiveHomeDir,
  resolveRuntimePaths,
} from "./data-locations.ts";

it("ignores relative XDG variables and uses absolute XDG variables", () => {
  const rel = resolveRuntimePaths({
    env: {
      HOME: "/virtual/home",
      XDG_CONFIG_HOME: "cfg",
      XDG_DATA_HOME: "data",
      XDG_STATE_HOME: "state",
    },
  });
  expect(rel.configDir).toBe("/virtual/home/.config/orca-board");
  expect(rel.dataDir).toBe("/virtual/home/.local/share/orca-board");
  expect(rel.stateDir).toBe("/virtual/home/.local/state/orca-board");
  expect(rel.logDir).toBe("/virtual/home/.local/state/orca-board/logs");

  const abs = resolveRuntimePaths({
    env: {
      HOME: "/virtual/home",
      XDG_CONFIG_HOME: "/virtual/xc",
      XDG_DATA_HOME: "/virtual/xd",
      XDG_STATE_HOME: "/virtual/xs",
    },
  });
  expect(abs.configDir).toBe("/virtual/xc/orca-board");
  expect(abs.dataDir).toBe("/virtual/xd/orca-board");
  expect(abs.stateDir).toBe("/virtual/xs/orca-board");
  expect(abs.logDir).toBe("/virtual/xs/orca-board/logs");
});

it("falls back to system account home when HOME is empty, blank, relative, or unset", () => {
  const sysHome = userInfo().homedir;
  expect(resolveEffectiveHomeDir({ HOME: "" })).toBe(sysHome);
  expect(resolveEffectiveHomeDir({ HOME: "   " })).toBe(sysHome);
  expect(resolveEffectiveHomeDir({ HOME: "rel" })).toBe(sysHome);
  expect(resolveEffectiveHomeDir({})).toBe(sysHome);
  expect(resolveEffectiveHomeDir({ HOME: "/virtual/home" }, "/fallback")).toBe("/virtual/home");
  expect(resolveEffectiveHomeDir({ HOME: "" }, "/fallback")).toBe("/fallback");
});

it("separates accountConfigDir from ORCA_HOME-isolated configDir", () => {
  const paths = resolveRuntimePaths({
    env: {
      HOME: "/virtual/home",
      XDG_CONFIG_HOME: "/virtual/xc",
      ORCA_HOME: "/iso/a",
    },
  });
  expect(paths.isolated).toBe(true);
  expect(paths.orcaHomeRoot).toBe("/iso/a");
  expect(paths.configDir).toBe("/iso/a/config");
  expect(paths.accountConfigDir).toBe("/virtual/xc/orca-board");
  expect(resolveAccountConfigDir({ env: { HOME: "/virtual/home", ORCA_HOME: "/iso/a" } })).toBe(
    "/virtual/home/.config/orca-board",
  );
  expect(
    resolveAccountConfigDir({ env: { HOME: "/virtual/home", XDG_CONFIG_HOME: "rel-cfg" } }),
  ).toBe("/virtual/home/.config/orca-board");
});

it("handles blank --orca-home override, trims spaces, and resolves relative paths", () => {
  expect(normalizeOrcaHome("   ", { ORCA_HOME: "/iso/a" })).toBe("/iso/a");
  expect(normalizeOrcaHome(" /iso/b ", {})).toBe("/iso/b");
  expect(normalizeOrcaHome(" rel-iso ", {})).toBe(resolve("rel-iso"));
  expect(deriveIsolatedPort(" /iso/b ")).toBe(deriveIsolatedPort("/iso/b"));

  const relDirs = resolveRuntimePaths({
    env: {
      HOME: "/virtual/home",
      ORCA_DATA_DIR: "rel-data",
      ORCA_STATE_DIR: "rel-state",
      ORCA_LOG_DIR: " rel-log ",
    },
  });
  expect(relDirs.dataDir).toBe(resolve("rel-data"));
  expect(relDirs.stateDir).toBe(resolve("rel-state"));
  expect(relDirs.logDir).toBe(resolve("rel-log"));
  expect(relDirs.defaultPort).toBe(DEFAULT_SERVER_PORT);
});
