// #180-1 acceptance, criterion 2: the compiler stops a caller from treating exec output as text.
// These are type-level assertions: vitest runs them as no-ops, `pnpm run typecheck` is what passes or fails them.
// The trailing runtime expect only satisfies vitest/expect-expect, which does not count expectTypeOf here.
import { expect, expectTypeOf, it } from "vitest";
import type { HerdrClientPort } from "./herdr-types.ts";

type ExecOnMachineResult = Awaited<ReturnType<HerdrClientPort["execOnMachine"]>>;

it("criterion 2: execOnMachine stdout is assignable to Buffer and not to string", () => {
  expectTypeOf<ExecOnMachineResult["stdout"]>().toExtend<Buffer>();
  expectTypeOf<ExecOnMachineResult["stdout"]>().not.toExtend<string>();
  expect(true).toBe(true);
});

it("criterion 2: execOnMachine stderr is assignable to Buffer and not to string", () => {
  expectTypeOf<ExecOnMachineResult["stderr"]>().toExtend<Buffer>();
  expectTypeOf<ExecOnMachineResult["stderr"]>().not.toExtend<string>();
  expect(true).toBe(true);
});
