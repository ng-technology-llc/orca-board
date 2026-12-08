import type { IsolationStatusOutput } from "@orca-board/contract";
import { expect, it } from "vitest";
import {
  INITIAL_ISOLATION_TRACKER_STATE,
  deriveIsolationDisplay,
  evaluateIsolationDisplay,
  reduceIsolationTracker,
  type IsolationFetchOutcome,
  type IsolationTrackerState,
} from "./isolation-state.ts";

const ISOLATED: IsolationStatusOutput = {
  serverTime: "2026-12-07T12:00:00.000Z",
  state: "isolated",
  aiAccountInstalled: true,
  selfCheckPassed: true,
  bannerRed: false,
  machineCode: "m2",
  machineLabel: "orca-ai",
  checkedAt: "2026-12-07T12:00:00.000Z",
  failedCheckName: null,
  checks: [{ name: "owner_loopback_port_blocked", status: "pass", code: "blocked" }],
};

const FAILED: IsolationStatusOutput = {
  ...ISOLATED,
  state: "unisolated_check_failed",
  selfCheckPassed: false,
  bannerRed: true,
  failedCheckName: "network_isolation",
  checks: [{ name: "owner_loopback_port_blocked", status: "fail", code: "connected" }],
};

const NOT_CONFIGURED: IsolationStatusOutput = {
  ...ISOLATED,
  state: "unisolated_not_configured",
  aiAccountInstalled: false,
  selfCheckPassed: false,
  bannerRed: true,
  machineCode: null,
  machineLabel: null,
  checkedAt: null,
  failedCheckName: null,
  checks: [],
};

const UNCHECKED: IsolationStatusOutput = {
  ...ISOLATED,
  state: "unchecked",
  selfCheckPassed: false,
  bannerRed: true,
  checkedAt: null,
  checks: [],
};

const STATUS_POOL: readonly IsolationStatusOutput[] = [
  ISOLATED,
  FAILED,
  NOT_CONFIGURED,
  UNCHECKED,
];

function createPrng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface PendingFetch {
  readonly startedAtEventSeq: number;
  readonly requestSeq: number;
  readonly outcome: IsolationFetchOutcome;
}

interface TrialContext {
  state: IsolationTrackerState;
  sseSeq: number;
  reqSeq: number;
  lastConfirmedIsolated: boolean;
  blockedSinceIsolated: boolean;
  readonly inFlight: PendingFetch[];
  readonly violations: string[];
}

function expectedKindForStatus(status: IsolationStatusOutput): "isolated" | "red" | "unconfirmed" {
  if (status.state === "unchecked") return "unconfirmed";
  return status.state === "isolated" && !status.bannerRed ? "isolated" : "red";
}

function stepCompleteFetch(ctx: TrialContext, rand: () => number, label: string): void {
  const idx = Math.floor(rand() * ctx.inFlight.length);
  const [done] = ctx.inFlight.splice(idx, 1);
  if (done === undefined) return;
  const stale =
    done.startedAtEventSeq < ctx.state.latestEventSeq ||
    done.requestSeq < ctx.state.latestRequestSeq;
  ctx.state = reduceIsolationTracker(ctx.state, {
    type: "fetch_result",
    startedAtEventSeq: done.startedAtEventSeq,
    requestSeq: done.requestSeq,
    outcome: done.outcome,
  });
  const display = deriveIsolationDisplay(ctx.state);
  if (!done.outcome.ok) {
    if (display.kind === "isolated") ctx.violations.push(`${label}:error_showed_isolated`);
    ctx.lastConfirmedIsolated = false;
    ctx.blockedSinceIsolated = true;
    return;
  }
  if (stale) {
    if ((ctx.blockedSinceIsolated || !ctx.lastConfirmedIsolated) && display.kind === "isolated") {
      ctx.violations.push(`${label}:stale_ok_showed_isolated`);
    }
    return;
  }
  const expected = expectedKindForStatus(done.outcome.status);
  if (display.kind !== expected) ctx.violations.push(`${label}:expected_${expected}_got_${display.kind}`);
  ctx.lastConfirmedIsolated = expected === "isolated";
  ctx.blockedSinceIsolated = expected !== "isolated";
}

function stepTrial(ctx: TrialContext, rand: () => number, label: string): void {
  const roll = rand();
  if (roll < 0.28) {
    ctx.reqSeq += 1;
    const picked = STATUS_POOL[Math.floor(rand() * STATUS_POOL.length)] ?? FAILED;
    const outcome: IsolationFetchOutcome =
      rand() < 0.65
        ? { ok: true, status: picked }
        : { ok: false, errorCode: rand() < 0.5 ? "NETWORK_ERROR" : "INTERNAL_ERROR" };
    ctx.inFlight.push({ startedAtEventSeq: ctx.state.latestEventSeq, requestSeq: ctx.reqSeq, outcome });
    return;
  }
  if (roll < 0.62 && ctx.inFlight.length > 0) {
    stepCompleteFetch(ctx, rand, label);
    return;
  }
  if (roll < 0.85) {
    ctx.sseSeq = Math.max(ctx.sseSeq + 1, ctx.state.latestEventSeq + 1);
    const picked = STATUS_POOL[Math.floor(rand() * STATUS_POOL.length)] ?? FAILED;
    ctx.state = reduceIsolationTracker(ctx.state, { type: "sse_event", eventSeq: ctx.sseSeq, status: picked });
    const expected = expectedKindForStatus(picked);
    const actual = deriveIsolationDisplay(ctx.state).kind;
    if (actual !== expected) ctx.violations.push(`${label}:sse_expected_${expected}_got_${actual}`);
    ctx.lastConfirmedIsolated = expected === "isolated";
    ctx.blockedSinceIsolated = expected !== "isolated";
    return;
  }
  ctx.state = reduceIsolationTracker(ctx.state, { type: "reset" });
  ctx.lastConfirmedIsolated = false;
  ctx.blockedSinceIsolated = true;
  if (deriveIsolationDisplay(ctx.state).kind !== "unconfirmed") {
    ctx.violations.push(`${label}:reset_not_unconfirmed`);
  }
}

it("keeps banner unconfirmed or red on 503 after isolated, resync reset, and stale isolated HTTP response", () => {
  expect(evaluateIsolationDisplay([])).toEqual({ kind: "unconfirmed" });
  expect(
    evaluateIsolationDisplay([
      { type: "fetch_result", startedAtEventSeq: 0, requestSeq: 1, outcome: { ok: true, status: ISOLATED } },
      { type: "fetch_result", startedAtEventSeq: 0, requestSeq: 2, outcome: { ok: false, errorCode: "NETWORK_ERROR" } },
    ]),
  ).toEqual({ kind: "unconfirmed" });
  expect(
    evaluateIsolationDisplay([
      { type: "sse_event", eventSeq: 1, status: FAILED },
      { type: "fetch_result", startedAtEventSeq: 0, requestSeq: 1, outcome: { ok: true, status: ISOLATED } },
    ]),
  ).toEqual({ kind: "red", status: FAILED });
  expect(
    evaluateIsolationDisplay([
      { type: "sse_event", eventSeq: 1, status: ISOLATED },
      { type: "reset" },
      { type: "fetch_result", startedAtEventSeq: 1, requestSeq: 1, outcome: { ok: true, status: ISOLATED } },
    ]),
  ).toEqual({ kind: "unconfirmed" });
  expect(
    evaluateIsolationDisplay([
      { type: "sse_event", eventSeq: 1, status: ISOLATED },
      { type: "reset" },
      { type: "fetch_result", startedAtEventSeq: 2, requestSeq: 2, outcome: { ok: true, status: ISOLATED } },
    ]),
  ).toEqual({ kind: "isolated", status: ISOLATED });
  expect(
    evaluateIsolationDisplay([
      { type: "fetch_result", startedAtEventSeq: 0, requestSeq: 1, outcome: { ok: true, status: UNCHECKED } },
    ]),
  ).toEqual({ kind: "unconfirmed" });
});

it("property: across 500 randomized interleavings of SSE events, HTTP fetches, errors, and resets, no error or stale response ever yields isolated", () => {
  const rand = createPrng(0x97a11ce5);
  const allViolations: string[] = [];
  for (let trial = 0; trial < 500; trial += 1) {
    const ctx: TrialContext = {
      state: INITIAL_ISOLATION_TRACKER_STATE,
      sseSeq: 0,
      reqSeq: 0,
      lastConfirmedIsolated: false,
      blockedSinceIsolated: true,
      inFlight: [],
      violations: allViolations,
    };
    const steps = 10 + Math.floor(rand() * 25);
    for (let step = 0; step < steps; step += 1) {
      stepTrial(ctx, rand, `t${String(trial)}s${String(step)}`);
    }
  }
  expect(allViolations).toEqual([]);
});
