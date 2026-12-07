import { expect, it } from "vitest";
import type { HerdrTerminal } from "../adapters/herdr-types.ts";
import { recognizeAgentProvider } from "./agent-recognition.ts";
import {
  classifyTerminalExit,
  computeLiveAgentStatus,
  extractAgentActivity,
} from "./status-calculator.ts";

function makeTerminal(overrides?: Partial<HerdrTerminal>): HerdrTerminal {
  return {
    address: "t1",
    name: "agent-1",
    labels: {},
    argv: ["bash"],
    cwd: "/tmp/demo",
    state: "live",
    created_ms: 1700000000000,
    title: "",
    turn: 0,
    reported: false,
    status: null,
    status_ms: null,
    foreground: null,
    ...overrides,
  };
}

it("recognizes providers via OSC 7501 status.app, wrapper argv, labels, and persisted record", () => {
  expect(
    recognizeAgentProvider({
      terminal: makeTerminal({ status: { state: "working", app: "claude-code" }, reported: true }),
      persistedProvider: null,
    }),
  ).toBe("claude_code");

  expect(
    recognizeAgentProvider({
      terminal: makeTerminal({
        foreground: {
          pid: 123,
          name: "node",
          argv: ["node", "/usr/local/bin/agy-swap", "run", "--model", "fast"],
          cwd: "/tmp/demo",
        },
      }),
      persistedProvider: null,
    }),
  ).toBe("agy");

  expect(
    recognizeAgentProvider({
      terminal: makeTerminal({
        argv: ["claude"],
        foreground: { pid: 456, name: "zsh", argv: ["-zsh"], cwd: "/tmp/demo" },
      }),
      persistedProvider: "claude_code",
    }),
  ).toBeNull();

  expect(
    recognizeAgentProvider({
      terminal: makeTerminal({ state: "finished", exit_code: 1, status: null, foreground: null }),
      persistedProvider: "agy",
    }),
  ).toBe("agy");
});

it("maps live statuses including waiting kinds, new_reply/idle read transitions, and unreported", () => {
  expect(
    computeLiveAgentStatus({ status: { state: "blocked", kind: "permission" }, reported: true, turn: 1, readUpToTurn: 0 }),
  ).toEqual({ status: "waiting", waitingKind: "approval" });
  expect(
    computeLiveAgentStatus({ status: { state: "blocked", kind: "question" }, reported: true, turn: 1, readUpToTurn: 0 }),
  ).toEqual({ status: "waiting", waitingKind: "answer" });
  expect(
    computeLiveAgentStatus({ status: { state: "blocked", kind: "auth" }, reported: true, turn: 1, readUpToTurn: 0 }),
  ).toEqual({ status: "waiting", waitingKind: "login" });
  expect(
    computeLiveAgentStatus({ status: { state: "done" }, reported: true, turn: 2, readUpToTurn: 1 }),
  ).toEqual({ status: "new_reply", waitingKind: null });
  expect(
    computeLiveAgentStatus({ status: { state: "done" }, reported: true, turn: 2, readUpToTurn: 2 }),
  ).toEqual({ status: "idle", waitingKind: null });
  expect(
    computeLiveAgentStatus({ status: null, reported: false, turn: 0, readUpToTurn: 0 }),
  ).toEqual({ status: "unreported", waitingKind: null });
});

it("classifies normal exits vs crashes and extracts bounded activity text", () => {
  expect(classifyTerminalExit({ exit_code: 0, signal: null })).toBe("normal");
  expect(classifyTerminalExit({ exit_code: null, signal: 2 })).toBe("normal");
  expect(classifyTerminalExit({ exit_code: null, signal: 15 })).toBe("normal");
  expect(classifyTerminalExit({ exit_code: null, signal: 1 })).toBe("normal");
  expect(classifyTerminalExit({ exit_code: 1, signal: null })).toBe("crashed");
  expect(classifyTerminalExit({ exit_code: null, signal: 9 })).toBe("crashed");
  expect(classifyTerminalExit({ exit_code: null, signal: 11 })).toBe("crashed");
  expect(classifyTerminalExit({ reason: "holder_lost" })).toBe("crashed");

  expect(
    extractAgentActivity(
      makeTerminal({
        status: { state: "working", msg: "Running tests", title: "Fallback" },
        title: "Terminal title",
      }),
    ),
  ).toBe("Running tests");
  expect(extractAgentActivity(makeTerminal({ title: "Terminal title only" }))).toBe("Terminal title only");
  expect(extractAgentActivity(makeTerminal({ state: "finished", title: "Ignored" }))).toBeNull();
});
