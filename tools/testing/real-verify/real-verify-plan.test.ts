import { userInfo } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_SERVER_PORT,
  DEFAULT_SERVICE_NAME,
  ORCA_DATA_DIR_ENV,
  ORCA_HOME_ENV,
  ORCA_ISOLATED_RUN_ENV,
  ORCA_LOG_DIR_ENV,
  ORCA_PORT_ENV,
  ORCA_STATE_DIR_ENV,
  ORCA_URL_ENV,
  XDG_CACHE_HOME_ENV,
  XDG_CONFIG_HOME_ENV,
  deriveIsolatedPort,
  deriveIsolatedServiceIdentity,
} from "@orca-board/host-runtime";
import { expect, it } from "vitest";
import {
  parseVerifyArgv,
  planRealVerifyRun,
  type PlanRealVerifyResult,
  type RealVerifyPlan,
} from "./real-verify-plan.ts";

const SAFE_ENV: Readonly<Record<string, string>> = {
  HOME: "/virtual/home",
  [XDG_CONFIG_HOME_ENV]: "/virtual/config",
  [XDG_CACHE_HOME_ENV]: "/virtual/cache",
};

function unwrapPlan(res: PlanRealVerifyResult): RealVerifyPlan {
  if (!res.ok) {
    throw new Error(`Expected ok plan, got refusal: ${res.reason}`);
  }
  return res.plan;
}

function unwrapRefusal(res: PlanRealVerifyResult, context: string): string {
  if (res.ok) {
    throw new Error(`Expected refusal for ${context}, got ok plan`);
  }
  return res.reason;
}

it("parses leading --, --instance forms, and --clean without consuming orca flags", () => {
  expect(parseVerifyArgv(["--", "serve"])).toEqual({
    ok: true,
    instanceName: "default",
    clean: false,
    orcaArgs: ["serve"],
  });
  expect(parseVerifyArgv(["--", "--instance", "qa-1", "service", "install"])).toEqual({
    ok: true,
    instanceName: "qa-1",
    clean: false,
    orcaArgs: ["service", "install"],
  });
  expect(parseVerifyArgv(["--instance=qa-2", "--clean"])).toEqual({
    ok: true,
    instanceName: "qa-2",
    clean: true,
    orcaArgs: [],
  });
  expect(parseVerifyArgv(["--", "--url", "http://127.0.0.1:50000", "serve"])).toEqual({
    ok: true,
    instanceName: "default",
    clean: false,
    orcaArgs: ["--url", "http://127.0.0.1:50000", "serve"],
  });
});

it("rejects invalid instance names, missing instance value, or duplicate --instance", () => {
  for (const bad of ["UPPER", "under_score", "dot.name", "../escape", "a/b", "-lead", ""]) {
    const res = parseVerifyArgv(["--instance", bad, "serve"]);
    expect(res.ok).toBe(false);
  }
  expect(parseVerifyArgv(["--instance"]).ok).toBe(false);
  expect(parseVerifyArgv(["--instance", "a", "--instance", "b", "serve"]).ok).toBe(false);
});

it("plans default and custom-port verification runs with isolated env", () => {
  const defaultPlan = unwrapPlan(
    planRealVerifyRun(["--", "serve"], {
      ...SAFE_ENV,
      [ORCA_HOME_ENV]: "/virtual/non-owner-home",
      [ORCA_DATA_DIR_ENV]: "/virtual/non-owner-data",
    }),
  );
  const expectedDir = "/virtual/cache/orca-board-verify/default";
  expect(defaultPlan.instanceName).toBe("default");
  expect(defaultPlan.instanceDir).toBe(expectedDir);
  expect(defaultPlan.port).toBe(deriveIsolatedPort(expectedDir));
  expect(defaultPlan.serviceName).toBe(deriveIsolatedServiceIdentity(expectedDir).serviceName);
  expect(defaultPlan.clean).toBe(false);
  expect(defaultPlan.orcaArgs).toEqual(["serve"]);
  expect(defaultPlan.verifyEnv[ORCA_HOME_ENV]).toBe(expectedDir);
  expect(defaultPlan.verifyEnv[ORCA_ISOLATED_RUN_ENV]).toBe("1");
  expect(defaultPlan.verifyEnv[ORCA_DATA_DIR_ENV]).toBeUndefined();

  const customPortPlan = unwrapPlan(
    planRealVerifyRun(["serve"], {
      ...SAFE_ENV,
      [ORCA_PORT_ENV]: "51234",
    }),
  );
  expect(customPortPlan.port).toBe(51234);
});

it("refuses owner-copy collisions via env vars and CLI flags including inline --flag=value", () => {
  const sysHome = userInfo().homedir;
  const ownerConfig = join(sysHome, ".config", DEFAULT_SERVICE_NAME);
  const ownerData = join(sysHome, ".local", "share", DEFAULT_SERVICE_NAME);
  const ownerState = join(sysHome, ".local", "state", DEFAULT_SERVICE_NAME);
  const ownerLog = join(ownerState, "logs");
  const ownerPort = String(DEFAULT_SERVER_PORT);

  const cases: readonly {
    readonly argv: readonly string[];
    readonly env: Readonly<Record<string, string>>;
    readonly needle: string;
  }[] = [
    { argv: ["serve"], env: { ...SAFE_ENV, [ORCA_HOME_ENV]: "" }, needle: ORCA_HOME_ENV },
    { argv: ["serve"], env: { ...SAFE_ENV, [ORCA_HOME_ENV]: "   " }, needle: ORCA_HOME_ENV },
    { argv: ["serve"], env: { ...SAFE_ENV, [ORCA_HOME_ENV]: ownerData }, needle: ORCA_HOME_ENV },
    { argv: ["serve"], env: { ...SAFE_ENV, [ORCA_DATA_DIR_ENV]: ownerData }, needle: ORCA_DATA_DIR_ENV },
    { argv: ["serve"], env: { ...SAFE_ENV, [ORCA_STATE_DIR_ENV]: ownerState }, needle: ORCA_STATE_DIR_ENV },
    { argv: ["serve"], env: { ...SAFE_ENV, [ORCA_LOG_DIR_ENV]: ownerLog }, needle: ORCA_LOG_DIR_ENV },
    { argv: ["serve"], env: { ...SAFE_ENV, [ORCA_PORT_ENV]: ownerPort }, needle: ownerPort },
    { argv: ["serve"], env: { ...SAFE_ENV, [ORCA_URL_ENV]: `http://127.0.0.1:${ownerPort}` }, needle: ownerPort },
    { argv: ["serve", `--orca-home=${ownerConfig}`], env: SAFE_ENV, needle: "--orca-home" },
    { argv: ["serve", `--port=${ownerPort}`], env: SAFE_ENV, needle: ownerPort },
    { argv: [`--url=http://localhost:${ownerPort}`, "serve"], env: SAFE_ENV, needle: ownerPort },
    { argv: ["service", "install", `--name=${DEFAULT_SERVICE_NAME}`], env: SAFE_ENV, needle: "--name" },
    { argv: ["--clean", "serve"], env: SAFE_ENV, needle: "--clean" },
    { argv: [], env: SAFE_ENV, needle: "verify:real" },
  ];

  for (const item of cases) {
    const reason = unwrapRefusal(planRealVerifyRun(item.argv, item.env), JSON.stringify(item));
    expect(reason).toContain(item.needle);
  }
});
