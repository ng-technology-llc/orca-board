import type {
  HerdrObservedTerminal,
  PracticeObservedSummary,
  PracticeScenarioSpec,
} from "./types.ts";

const NORMAL_EXIT_SIGNALS: ReadonlySet<number> = new Set([1, 2, 15]);

function matchesLiveScenario(
  spec: PracticeScenarioSpec,
  terminal: HerdrObservedTerminal,
): boolean {
  if (terminal.state !== "live") {
    return false;
  }
  const st = terminal.status;
  switch (spec.scenarioKind) {
    case "unreported":
      return !terminal.reported && (st === null || st === undefined);
    case "idle":
      return terminal.reported && st?.state === "idle";
    case "working":
      return st?.state === "working";
    case "waiting_approval":
      return st?.state === "blocked" && st.kind === "permission";
    case "waiting_answer":
      return st?.state === "blocked" && st.kind === "question";
    case "waiting_login":
      return st?.state === "blocked" && st.kind === "auth";
    case "new_reply":
      return st?.state === "done" && terminal.turn >= 1;
    case "error":
      return st?.state === "error";
    case "normal_exit":
    case "crash_exit":
      return false;
  }
}

function matchesExitScenario(
  spec: PracticeScenarioSpec,
  terminal: HerdrObservedTerminal,
): boolean {
  if (terminal.state !== "finished") {
    return false;
  }
  const signal = terminal.signal ?? null;
  const exitCode = terminal.exit_code ?? null;
  if (spec.scenarioKind === "normal_exit") {
    if (signal !== null) {
      return NORMAL_EXIT_SIGNALS.has(signal);
    }
    return exitCode === 0;
  }
  if (spec.scenarioKind === "crash_exit") {
    if (signal !== null) {
      return !NORMAL_EXIT_SIGNALS.has(signal);
    }
    return exitCode !== null && exitCode !== 0;
  }
  return false;
}

export function matchesScenarioExpectation(
  spec: PracticeScenarioSpec,
  terminal: HerdrObservedTerminal,
): boolean {
  return spec.expectedExitBehavior === "live"
    ? matchesLiveScenario(spec, terminal)
    : matchesExitScenario(spec, terminal);
}

export function buildObservedSummary(
  spec: PracticeScenarioSpec,
  terminal: HerdrObservedTerminal | null,
  detail: string | null = null,
): PracticeObservedSummary {
  if (terminal === null) {
    return {
      hcState: "missing",
      reported: false,
      statusState: null,
      statusKind: null,
      exitCode: null,
      signal: null,
      turn: 0,
      matchedExpectation: false,
      detail,
    };
  }
  return {
    hcState: terminal.state,
    reported: terminal.reported,
    statusState: terminal.status?.state ?? null,
    statusKind: terminal.status?.kind ?? null,
    exitCode: terminal.exit_code ?? null,
    signal: terminal.signal ?? null,
    turn: terminal.turn,
    matchedExpectation: matchesScenarioExpectation(spec, terminal),
    detail: detail ?? terminal.status?.msg ?? null,
  };
}

export function buildNotLaunchedSummary(): PracticeObservedSummary {
  return {
    hcState: "not_launched",
    reported: false,
    statusState: null,
    statusKind: null,
    exitCode: null,
    signal: null,
    turn: 0,
    matchedExpectation: false,
    detail: "Generated workspace only (--no-launch).",
  };
}
