import { expect, it } from "vitest";
import { HerdrListResultSchema, HerdrTerminalSchema } from "./herdr-types.ts";

/*
 * #351 第 1 条：后台解析 herdr-core 终端记录时保留 `parent`。
 * 记录照 `hc schema` 的 Terminal 原样造（含后台不认的字段）：`parent` 是起它的那个终端（如 "t3"），
 * 开起来时定下，没有时为 null（schema 里默认 null）。
 */
function rawTerminalRecord(extra: Record<string, unknown>): Record<string, unknown> {
  return {
    address: "t4",
    argv: ["sleep", "300"],
    cols: 200,
    created_ms: 1_796_000_000_000,
    cwd: "/work/demo",
    die_with_parent: true,
    exit_code: null,
    finished_ms: null,
    keep: false,
    labels: { role: "reviewer" },
    name: "child-1",
    notify: true,
    pid: 4242,
    reason: null,
    reported: false,
    rm: false,
    rows: 120,
    screen: "exact",
    signal: null,
    state: "live",
    status: null,
    status_ms: null,
    template: null,
    title: "",
    turn: 0,
    ...extra,
  };
}

it("#351 1 带 \"parent\": \"t3\" 的终端记录经后台解析后保留 parent（单条记录和 terminal.list 结果都一样）", () => {
  expect(HerdrTerminalSchema.parse(rawTerminalRecord({ parent: "t3" }))).toHaveProperty("parent", "t3");
  const listed = HerdrListResultSchema.parse({
    terminals: [rawTerminalRecord({ parent: "t3" })],
    hidden_finished: 0,
    machines: [],
  });
  expect(listed.terminals[0]).toHaveProperty("parent", "t3");
});

it("#351 1 parent 为 null 或没有 parent 的终端记录也能解析，得到 null", () => {
  expect(HerdrTerminalSchema.parse(rawTerminalRecord({ parent: null }))).toHaveProperty("parent", null);
  expect(HerdrTerminalSchema.parse(rawTerminalRecord({}))).toHaveProperty("parent", null);
});
