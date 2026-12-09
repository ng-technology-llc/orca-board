import { expect, it } from "vitest";
import {
  ORCA_DATA_DIR_ENV,
  ORCA_HOME_ENV,
  ORCA_LOG_DIR_ENV,
  ORCA_PORT_ENV,
  ORCA_STATE_DIR_ENV,
  XDG_CONFIG_HOME_ENV,
} from "../paths/data-locations.ts";
import { ORCA_ISOLATED_RUN_ENV } from "../paths/owner-copy.ts";
import { buildRealVerifyEnv } from "./real-verify-env.ts";

it("builds isolated real-verify env without reading marker from process.env", () => {
  const savedMarker = process.env[ORCA_ISOLATED_RUN_ENV];
  Reflect.deleteProperty(process.env, ORCA_ISOLATED_RUN_ENV);
  try {
    const outer: Readonly<Record<string, string | undefined>> = {
      PATH: "/usr/bin:/bin",
      HOME: "/virtual/home",
      [XDG_CONFIG_HOME_ENV]: "/virtual/config",
      [ORCA_HOME_ENV]: "/virtual/outer-home",
      [ORCA_DATA_DIR_ENV]: "/virtual/outer-data",
      [ORCA_STATE_DIR_ENV]: "/virtual/outer-state",
      [ORCA_LOG_DIR_ENV]: "/virtual/outer-logs",
      [ORCA_PORT_ENV]: "51234",
    };
    const result = buildRealVerifyEnv("/virtual/cache/orca-board-verify/default", outer);
    expect(result[ORCA_ISOLATED_RUN_ENV]).toBe("1");
    expect(result[ORCA_HOME_ENV]).toBe("/virtual/cache/orca-board-verify/default");
    expect(result[ORCA_DATA_DIR_ENV]).toBeUndefined();
    expect(result[ORCA_STATE_DIR_ENV]).toBeUndefined();
    expect(result[ORCA_LOG_DIR_ENV]).toBeUndefined();
    expect(result["HOME"]).toBe("/virtual/home");
    expect(result[XDG_CONFIG_HOME_ENV]).toBe("/virtual/config");
    expect(result[ORCA_PORT_ENV]).toBe("51234");
    expect(outer[ORCA_HOME_ENV]).toBe("/virtual/outer-home");
  } finally {
    if (savedMarker !== undefined) {
      process.env[ORCA_ISOLATED_RUN_ENV] = savedMarker;
    }
  }
});

it("rejects blank orcaHome directory", () => {
  expect(() => buildRealVerifyEnv("   ", {})).toThrow(ORCA_HOME_ENV);
});
