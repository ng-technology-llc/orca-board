import { expect, it } from "vitest";
import { deriveIsolatedServiceIdentity } from "./service-identity.ts";

it("derives deterministic isolated service identity from ORCA_HOME", () => {
  const a = deriveIsolatedServiceIdentity("/virtual/verify/default");
  const b = deriveIsolatedServiceIdentity(" /virtual/verify/default/ ");
  expect(a).toEqual(b);
  expect(a.serviceName).toMatch(/^orca-board-[0-9a-f]{8}$/u);
  expect(a.systemdUnit).toBe(`${a.serviceName}.service`);
  expect(a.darwinLabel).toBe(`io.orca-board.s-${a.serviceName.slice("orca-board-".length)}`);

  const other = deriveIsolatedServiceIdentity("/virtual/verify/qa-1");
  expect(other.serviceName).not.toBe(a.serviceName);
});
