import { expect, it } from "vitest";
import {
  buildFakeLaunchctlScript,
  parseLaunchdPlistEnvironment,
} from "./launchd-env.ts";

it("parses XML-escaped EnvironmentVariables from a launchd plist", () => {
  const plist = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<plist version="1.0">',
    "<dict>",
    "  <key>Label</key>",
    "  <string>io.orca-board.s-12345678</string>",
    "  <key>EnvironmentVariables</key>",
    "  <dict>",
    "    <key>HC_SESSION</key>",
    "    <string>orca-verify-abcdef12</string>",
    "    <key>ORCA_HOME</key>",
    "    <string>/tmp/a&amp;b/&lt;c&gt;/&apos;d&apos;/&quot;e&quot;</string>",
    "    <key>ORCA_ISOLATED_RUN</key>",
    "    <string>1</string>",
    "  </dict>",
    "</dict>",
    "</plist>",
  ].join("\n");

  expect(parseLaunchdPlistEnvironment(plist)).toEqual({
    HC_SESSION: "orca-verify-abcdef12",
    ORCA_HOME: `/tmp/a&b/<c>/'d'/"e"`,
    ORCA_ISOLATED_RUN: "1",
  });
  expect(parseLaunchdPlistEnvironment("<plist><dict></dict></plist>")).toEqual({});
});

it("generates stateful fake launchctl scripts with optional owner-default guard", () => {
  const openScript = buildFakeLaunchctlScript({
    logFile: "/tmp/s/managers.log",
    stateDir: "/tmp/s/launchd-state",
  });
  expect(openScript).toContain("#!/bin/sh");
  expect(openScript).toContain("exit 113");
  expect(openScript).not.toContain("io.orca-board.server");

  const guardedScript = buildFakeLaunchctlScript({
    logFile: "/tmp/s/managers.log",
    stateDir: "/tmp/s/launchd-state",
    rejectOwnerDefault: true,
  });
  expect(guardedScript).toContain("io.orca-board.server");
});
