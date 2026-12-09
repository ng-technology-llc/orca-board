// #180-1 acceptance, criterion 4: fake herdr clients in tests build exec results with the shared fixture.
// Scans source text, starts no process. A hand-written exec result is recognised by its `timed_out` object key
// (quoted or not); outside the allow list below, no test or test helper under apps/server/src may contain one.
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const ADAPTERS_DIR = dirname(fileURLToPath(import.meta.url));
const SERVER_SRC = resolve(ADAPTERS_DIR, "..");
const REPO_ROOT = resolve(SERVER_SRC, "../../..");

// Same test / test-helper naming the repo's eslint config and knip treat as non-product code.
const TEST_OR_HELPER = /(?:\.test\.tsx?|-test-fixture\.tsx?|\.(?:integration|e2e)-helper\.tsx?)$|(?:^|\/)testing\/.+\.tsx?$/u;
const KEY = "timed_out";
const EXEC_RESULT_KEY = new RegExp(String.raw`(?:^|[^\w.$])["']?${KEY}["']?\s*:`, "mu");

// Checked one by one against main at 106e334: every other file that had the key was a fake execOnMachine
// (or a fake in-process connection) written in TypeScript, which can import the shared fixture instead.
const ALLOWED: ReadonlyMap<string, string> = new Map([
  [
    "apps/server/src/adapters/herdr-exec-test-fixture.ts",
    "the shared fixture itself: the one place a fake exec result is spelled out",
  ],
  [
    "apps/server/src/adapters/herdr-client.integration.test.ts",
    "fake hc server: a standalone node script run as the hc binary, answering machine.exec in herdr-core's wire format; it cannot import TypeScript",
  ],
  [
    "apps/server/src/adapters/herdr-client.exec-bytes.integration.test.ts",
    "fake hc server for criterion 1: a standalone node script that answers machine.exec with base64 exactly like real hc",
  ],
  [
    "apps/server/src/board-front-gate-test-fixture.ts",
    "fake hc server for the browser fixture: a standalone node script whose fallback JSON-RPC reply is a wire-format exec result",
  ],
  [
    "apps/server/src/board-isolation-restart.integration.test.ts",
    "fake hc server: a standalone node script whose fallback JSON-RPC reply is a wire-format exec result",
  ],
]);

function testAndHelperFiles(): string[] {
  return readdirSync(SERVER_SRC, { recursive: true, encoding: "utf8" })
    .filter((rel) => !/(?:^|\/)(?:node_modules|dist)(?:\/|$)/u.test(rel))
    .filter((rel) => TEST_OR_HELPER.test(rel))
    .map((rel) => relative(REPO_ROOT, join(SERVER_SRC, rel)))
    .sort();
}

it("criterion 4: hand-written exec results appear only in the shared fixture and the fake hc servers", () => {
  const files = testAndHelperFiles();
  // Guards against a scan that silently finds nothing.
  expect(files).toContain("apps/server/src/adapters/herdr-exec-test-fixture.ts");
  expect(files).toContain("apps/server/src/adapters/herdr-client.integration.test.ts");
  expect(EXEC_RESULT_KEY.test(`{ code: 0, ${KEY}: false }`)).toBe(true);
  expect(EXEC_RESULT_KEY.test(`{"code":0,"${KEY}":false}`)).toBe(true);
  expect(EXEC_RESULT_KEY.test(`if (res.${KEY} || res.code !== 0) {`)).toBe(false);

  const offenders = files
    .filter((file) => !ALLOWED.has(file))
    .filter((file) => EXEC_RESULT_KEY.test(readFileSync(join(REPO_ROOT, file), "utf8")));
  expect(offenders).toEqual([]);
});
