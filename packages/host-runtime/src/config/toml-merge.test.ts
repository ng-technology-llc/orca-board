import { expect, it } from "vitest";
import { findTomlPathLine, mergeConfigRecords } from "./toml-merge.ts";

it("deeply merges plain records and replaces arrays", () => {
  const merged = mergeConfigRecords(
    { server: { host: "127.0.0.1", port: 47821 }, models: [{ role: "worker" }] },
    { server: { port: 50000 }, models: [{ role: "lead" }] },
  );
  expect(merged).toEqual({
    server: { host: "127.0.0.1", port: 50000 },
    models: [{ role: "lead" }],
  });
});

it("locates exact line numbers for scalar fields and array-of-tables fields", () => {
  const toml = [
    "# comment",
    "[server]",
    'host = "0.0.0.0" # inline',
    "[[models]]",
    'role = "worker"',
    "[[models]]",
    'role = "bad"',
  ].join("\n");
  expect(findTomlPathLine(toml, ["server", "host"])).toBe(3);
  expect(findTomlPathLine(toml, ["models", 1, "role"])).toBe(7);
  expect(findTomlPathLine(toml, [])).toBe(1);
});
