import {
  DEFAULT_SERVER_PORT,
  DEFAULT_SERVICE_NAME,
  ORCA_ISOLATED_RUN_ENV,
  OwnerCopyCollisionError,
  type OwnerCopyCollision,
} from "@orca-board/host-runtime";
import { afterEach, expect, it, vi } from "vitest";
import { createI18nCliTranslator } from "./messages.ts";
import {
  buildOwnerCopyGuardFailure,
  defaultCliFetch,
  withIsolatedRunServiceEnv,
} from "./owner-copy-guard.ts";
import {
  createDefaultServicePlatformAdapter,
  usesRealServicePlatformIo,
} from "../system-service/service-platform.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});

it("formats localized zh-CN and en failure messages with targets and remediation hints", () => {
  const en = createI18nCliTranslator("en");
  const zh = createI18nCliTranslator("zh-CN");

  const portCollision: readonly OwnerCopyCollision[] = [
    {
      code: "OWNER_COPY_PORT_COLLISION",
      message: `Port ${String(DEFAULT_SERVER_PORT)} collides`,
      target: String(DEFAULT_SERVER_PORT),
    },
  ];
  for (const translator of [en, zh]) {
    const detail = buildOwnerCopyGuardFailure(portCollision, translator).envelope.error.detail ?? "";
    expect(detail).toContain(String(DEFAULT_SERVER_PORT));
    expect(detail).toContain("verify:real");
    expect(detail).toMatch(/(?:\bport\b|ORCA_PORT)[\s=:"'`]*0\b/iu);
  }

  const serviceCollision: readonly OwnerCopyCollision[] = [
    {
      code: "OWNER_COPY_SERVICE_NAME_COLLISION",
      message: `Service name "${DEFAULT_SERVICE_NAME}" collides`,
      target: DEFAULT_SERVICE_NAME,
    },
  ];
  for (const translator of [en, zh]) {
    const detail = buildOwnerCopyGuardFailure(serviceCollision, translator).envelope.error.detail ?? "";
    expect(detail).toContain(DEFAULT_SERVICE_NAME);
    expect(detail).toContain("verify:real");
    expect(detail).toContain("ORCA_HOME");
  }

  const mixedDetail =
    buildOwnerCopyGuardFailure(
      [
        ...portCollision,
        { code: "OWNER_COPY_DIR_COLLISION", message: "Dir collides", target: "/tmp/fake-owner-dir" },
      ],
      zh,
    ).envelope.error.detail ?? "";
  expect(mixedDetail).toContain("ORCA_HOME");
  expect(mixedDetail).toContain("--port 0");
  expect(mixedDetail).toContain("verify:real");
});

it("blocks defaultCliFetch to any host on the owner port in isolated mode", () => {
  vi.stubEnv(ORCA_ISOLATED_RUN_ENV, "1");
  for (const url of [
    `http://example.com:${String(DEFAULT_SERVER_PORT)}/api/v1/agents`,
    `http://[::1]:${String(DEFAULT_SERVER_PORT)}/health`,
    `https://10.0.0.1:${String(DEFAULT_SERVER_PORT)}/api/v1/agents`,
  ]) {
    expect(() => defaultCliFetch(new Request(url))).toThrow(OwnerCopyCollisionError);
  }
});

it("injects ORCA_ISOLATED_RUN into service environment only when isolated mode is active", () => {
  vi.stubEnv(ORCA_ISOLATED_RUN_ENV, undefined);
  expect(withIsolatedRunServiceEnv({ ORCA_SERVICE_MODE: "1" })).toEqual({ ORCA_SERVICE_MODE: "1" });

  vi.stubEnv(ORCA_ISOLATED_RUN_ENV, "1");
  expect(withIsolatedRunServiceEnv({ ORCA_SERVICE_MODE: "1" })).toEqual({
    ORCA_SERVICE_MODE: "1",
    [ORCA_ISOLATED_RUN_ENV]: "1",
  });
});

it("distinguishes real service platform IO from fake test adapters", () => {
  const realAdapter = createDefaultServicePlatformAdapter();
  expect(usesRealServicePlatformIo(realAdapter)).toBe(true);

  const fakeAdapter = createDefaultServicePlatformAdapter({
    runCommand: () =>
      Promise.resolve({ exitCode: 0, stdout: "", stderr: "", timedOut: false, spawnErrorCode: null }),
    writeFileAtomic: () => Promise.resolve(),
    removeFileIfExists: () => Promise.resolve(false),
  });
  expect(usesRealServicePlatformIo(fakeAdapter)).toBe(false);
});
