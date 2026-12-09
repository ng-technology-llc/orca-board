import { expect, it } from "vitest";
import { ORCA_ISOLATED_RUN_ENV } from "../paths/owner-copy.ts";
import {
  BASE_SUBPROCESS_ENV_KEYS,
  buildScrubbedSubprocessEnv,
  filterAllowedEnv,
} from "./subprocess-env.ts";

it("filters environment variables through the minimal allowlist", () => {
  expect(BASE_SUBPROCESS_ENV_KEYS).toContain("PATH");
  expect(BASE_SUBPROCESS_ENV_KEYS).toContain(ORCA_ISOLATED_RUN_ENV);
  const scrubbed = buildScrubbedSubprocessEnv({
    PATH: "/usr/bin",
    HOME: "/virtual/home",
    [ORCA_ISOLATED_RUN_ENV]: "1",
    ORCA_OWNER_TOKEN: "secret",
    SSH_AUTH_SOCK: "/tmp/ssh.sock",
    UNDEFINED_KEY: undefined,
  });
  expect(scrubbed).toEqual({
    PATH: "/usr/bin",
    HOME: "/virtual/home",
    [ORCA_ISOLATED_RUN_ENV]: "1",
  });

  expect(
    filterAllowedEnv({ A: "1", B: "2", C: undefined }, new Set(["A", "C"])),
  ).toEqual({ A: "1" });
});
