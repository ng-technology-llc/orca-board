import { expect, it } from "vitest";
import {
  REAL_VERIFY_HC_SESSION_PREFIX,
  deriveIsolatedServiceIdentity,
  deriveRealVerifyHcSession,
} from "./service-identity.ts";

it("derives deterministic isolated service identity from ORCA_HOME", () => {
  const a = deriveIsolatedServiceIdentity("/virtual/verify/default");
  const b = deriveIsolatedServiceIdentity(" /virtual/verify/default/ ");
  expect(a).toEqual(b);
  expect(a.serviceName).toBe("orca-board-b50e31e0");
  expect(a.serviceName).toMatch(/^orca-board-[0-9a-f]{8}$/u);
  expect(a.systemdUnit).toBe(`${a.serviceName}.service`);
  expect(a.darwinLabel).toBe(`io.orca-board.s-${a.serviceName.slice("orca-board-".length)}`);

  const other = deriveIsolatedServiceIdentity("/virtual/verify/qa-1");
  expect(other.serviceName).not.toBe(a.serviceName);
});

it("derives deterministic isolated herdr-core session names from ORCA_HOME", () => {
  const a = deriveRealVerifyHcSession("/virtual/verify/default");
  const b = deriveRealVerifyHcSession(" /virtual/verify/default/ ");
  expect(a).toBe(b);
  expect(a).toBe("orca-verify-a7f8bd21");
  expect(a.startsWith(REAL_VERIFY_HC_SESSION_PREFIX)).toBe(true);
  expect(a).toMatch(/^orca-verify-[0-9a-f]{8}$/u);
  expect(a).not.toBe("default");

  const other = deriveRealVerifyHcSession("/virtual/verify/qa-1");
  expect(other).not.toBe(a);
  expect(() => deriveRealVerifyHcSession("   ")).toThrow("orcaHome");
});
