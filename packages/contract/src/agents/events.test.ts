import { eventIterator } from "@orpc/contract";
import { describe, expect, it } from "vitest";
import {
  BoardEventSchema,
  SubscribeEventsInputSchema,
  decideSseResumeAction,
  deriveLocalProjectId,
  deriveRemoteProjectId,
  shouldApplyBoardEvent,
  type BoardEvent,
} from "../index.ts";

const TS = "2026-12-06T12:34:56.789Z";
const REMOTE_PROJECT_ID =
  deriveRemoteProjectId("https://github.com/ng-technology-llc/orca-board.git") ??
  "";
const OTHER_REMOTE_PROJECT_ID =
  deriveRemoteProjectId("https://codeberg.org/org/other.git") ?? "";
const LOCAL_M1_PROJECT_ID = deriveLocalProjectId("m1", "/tmp/scratch");

const SAMPLE_LOCAL_AGENT = {
  id: "m1:t3",
  terminalId: "m1:t3",
  machineCode: "m1",
  machineLabel: null,
  projectId: REMOTE_PROJECT_ID,
  name: "worker-1",
  parentTerminalId: null,
  roleLabel: null,
  groupLabel: null,
  provider: "agy",
  status: "working",
  waitingKind: null,
  statusSince: TS,
  activity: "editing contract",
  turnSeq: 1,
} as const;

const SAMPLE_REMOTE_AGENT = {
  id: "m2:t3",
  terminalId: "m2:t3",
  machineCode: "m2",
  machineLabel: "studio-box",
  projectId: REMOTE_PROJECT_ID,
  name: "worker-remote",
  parentTerminalId: null,
  roleLabel: null,
  groupLabel: null,
  provider: "claude_code",
  status: "idle",
  waitingKind: null,
  statusSince: TS,
  activity: null,
  turnSeq: 3,
} as const;

describe("events.subscribe input schema", () => {
  it("accepts empty input and non-negative integer afterSeq", () => {
    expect(SubscribeEventsInputSchema.safeParse({}).success).toBe(true);
    expect(SubscribeEventsInputSchema.safeParse({ afterSeq: 0 }).success).toBe(
      true,
    );
    expect(SubscribeEventsInputSchema.safeParse({ afterSeq: 42 }).success).toBe(
      true,
    );
  });

  it("rejects negative, fractional, string, and extra fields", () => {
    for (const bad of [
      { afterSeq: -1 },
      { afterSeq: 1.5 },
      { afterSeq: "42" },
      { afterSeq: 1, unknown: true },
    ]) {
      expect(SubscribeEventsInputSchema.safeParse(bad).success).toBe(false);
    }
  });
});

const VALID_BOARD_EVENTS: readonly BoardEvent[] = [
  { kind: "snapshot", seq: 0, serverTime: TS, reason: "initial", projects: [] },
  {
    kind: "snapshot",
    seq: 10,
    serverTime: TS,
    reason: "resync",
    projects: [
      {
        kind: "remote_repo",
        id: REMOTE_PROJECT_ID,
        machineCode: null,
        name: "orca-board",
        agents: [SAMPLE_LOCAL_AGENT, SAMPLE_REMOTE_AGENT],
      },
    ],
  },
  {
    kind: "agent_upserted",
    seq: 11,
    serverTime: TS,
    project: {
      kind: "remote_repo",
      id: REMOTE_PROJECT_ID,
      machineCode: null,
      name: "orca-board",
    },
    agent: SAMPLE_REMOTE_AGENT,
  },
  {
    kind: "agent_removed",
    seq: 12,
    serverTime: TS,
    agentId: "m2:t3",
    projectId: REMOTE_PROJECT_ID,
  },
  {
    kind: "agent_removed",
    seq: 13,
    serverTime: TS,
    agentId: "m1:t7",
    projectId: LOCAL_M1_PROJECT_ID,
  },
  {
    kind: "agent_activity",
    seq: 13,
    serverTime: TS,
    agentId: "m2:t3",
    activity: "running vitest",
  },
  {
    kind: "agent_activity",
    seq: 13,
    serverTime: TS,
    agentId: "m2:t3",
    activity: null,
  },
];

const INVALID_BOARD_EVENTS: readonly unknown[] = [
  {
    kind: "snapshot",
    seq: 1,
    serverTime: TS,
    reason: "initial",
    projects: [
      { kind: "remote_repo", id: REMOTE_PROJECT_ID, machineCode: null, name: "a", agents: [SAMPLE_LOCAL_AGENT] },
      { kind: "remote_repo", id: REMOTE_PROJECT_ID, machineCode: null, name: "b", agents: [SAMPLE_REMOTE_AGENT] },
    ],
  },
  {
    kind: "agent_upserted",
    seq: 0,
    serverTime: TS,
    project: { kind: "remote_repo", id: REMOTE_PROJECT_ID, machineCode: null, name: "orca-board" },
    agent: SAMPLE_LOCAL_AGENT,
  },
  {
    kind: "agent_upserted",
    seq: 1,
    serverTime: TS,
    project: { kind: "remote_repo", id: OTHER_REMOTE_PROJECT_ID, machineCode: null, name: "other" },
    agent: SAMPLE_LOCAL_AGENT,
  },
  {
    kind: "agent_removed",
    seq: 1,
    serverTime: TS,
    agentId: "m2:t3",
    projectId: LOCAL_M1_PROJECT_ID,
  },
  { kind: "agent_activity", seq: 1, serverTime: TS, agentId: "t3", activity: "bare id" },
  { kind: "agent_activity", seq: 1, serverTime: TS, agentId: "m2:t3", activity: "" },
  { kind: "unknown_event", seq: 1, serverTime: TS },
];

describe("BoardEventSchema variants", () => {
  it("accepts multi-machine snapshot, agent_upserted, agent_removed, and agent_activity", () => {
    for (const event of VALID_BOARD_EVENTS) {
      expect(BoardEventSchema.safeParse(event).success).toBe(true);
    }
  });

  it("rejects duplicate snapshot projects, zero durable seq, cross-machine local removal, and bad fields", () => {
    for (const event of INVALID_BOARD_EVENTS) {
      expect(BoardEventSchema.safeParse(event).success).toBe(false);
    }
  });

  it("carries machineReachable=false on remote upserts and rejects inconsistent snapshot reachability", () => {
    const unreachableRemote = { ...SAMPLE_REMOTE_AGENT, machineReachable: false };
    const reachableRemote = { ...SAMPLE_REMOTE_AGENT, id: "m2:t4", terminalId: "m2:t4", machineReachable: true };
    expect(
      BoardEventSchema.safeParse({
        kind: "agent_upserted",
        seq: 12,
        serverTime: TS,
        project: { kind: "remote_repo", id: REMOTE_PROJECT_ID, machineCode: null, name: "orca-board" },
        agent: unreachableRemote,
      }).success,
    ).toBe(true);
    expect(
      BoardEventSchema.safeParse({
        kind: "snapshot",
        seq: 12,
        serverTime: TS,
        reason: "resync",
        projects: [
          {
            kind: "remote_repo",
            id: REMOTE_PROJECT_ID,
            machineCode: null,
            name: "orca-board",
            agents: [unreachableRemote, reachableRemote],
          },
        ],
      }).success,
    ).toBe(false);
  });
});

it("resyncs on out-of-window afterSeq, afterSeq > latestSeq, and latestSeq === 0 with afterSeq", () => {
  expect(decideSseResumeAction({ afterSeq: undefined, oldestRetainedSeq: 1, latestSeq: 10 })).toBe("initial_snapshot");
  expect(decideSseResumeAction({ afterSeq: 0, oldestRetainedSeq: null, latestSeq: 0 })).toBe("resync_snapshot");
  expect(decideSseResumeAction({ afterSeq: 5, oldestRetainedSeq: null, latestSeq: 0 })).toBe("resync_snapshot");
  expect(decideSseResumeAction({ afterSeq: 11, oldestRetainedSeq: 1, latestSeq: 10 })).toBe("resync_snapshot");
  expect(decideSseResumeAction({ afterSeq: 49, oldestRetainedSeq: 51, latestSeq: 100 })).toBe("resync_snapshot");
  expect(decideSseResumeAction({ afterSeq: 50, oldestRetainedSeq: 51, latestSeq: 100 })).toBe("replay");
  expect(decideSseResumeAction({ afterSeq: 100, oldestRetainedSeq: 51, latestSeq: 100 })).toBe("replay");
});

it("enforces seq continuity, dedup, and pre-snapshot resync in shouldApplyBoardEvent", () => {
  const snapshot = VALID_BOARD_EVENTS[1];
  const upserted = VALID_BOARD_EVENTS[2];
  const activityAt13 = VALID_BOARD_EVENTS[5];
  expect(snapshot).toBeDefined();
  expect(upserted).toBeDefined();
  expect(activityAt13).toBeDefined();
  if (snapshot === undefined || upserted === undefined || activityAt13 === undefined) {
    return;
  }

  expect(shouldApplyBoardEvent(snapshot, 5)).toEqual({ apply: true, nextDurableSeq: 10, resync: false });
  expect(shouldApplyBoardEvent(upserted, 10)).toEqual({ apply: true, nextDurableSeq: 11, resync: false });
  expect(shouldApplyBoardEvent(upserted, 11)).toEqual({ apply: false, nextDurableSeq: 11, resync: false });
  expect(shouldApplyBoardEvent(upserted, 9)).toEqual({ apply: false, nextDurableSeq: 9, resync: true });
  expect(shouldApplyBoardEvent(upserted, null)).toEqual({ apply: false, nextDurableSeq: null, resync: true });
  expect(shouldApplyBoardEvent(activityAt13, 13)).toEqual({ apply: true, nextDurableSeq: 13, resync: false });
  expect(shouldApplyBoardEvent(activityAt13, 14)).toEqual({ apply: false, nextDurableSeq: 14, resync: false });
  expect(shouldApplyBoardEvent(activityAt13, 12)).toEqual({ apply: false, nextDurableSeq: 12, resync: true });
  expect(shouldApplyBoardEvent(activityAt13, null)).toEqual({ apply: false, nextDurableSeq: null, resync: true });
});

async function* yieldEvents<T>(items: readonly T[]): AsyncGenerator<T, void, void> {
  for (const item of items) {
    await Promise.resolve();
    yield item;
  }
}

async function drainValidatedIterator(
  validated:
    | { readonly value: AsyncIterable<BoardEvent> }
    | { readonly issues: readonly unknown[] },
): Promise<readonly BoardEvent[]> {
  if (!("value" in validated)) {
    throw new Error("Expected validated async iterator");
  }
  const received: BoardEvent[] = [];
  for await (const item of validated.value) {
    received.push(item);
  }
  return received;
}

describe("oRPC eventIterator stream validation", () => {
  it("validates yielded BoardEvent items and rejects malformed chunks", async () => {
    const schema = eventIterator(BoardEventSchema);
    const validStream = yieldEvents<BoardEvent>([
      { kind: "snapshot", seq: 0, serverTime: TS, reason: "initial", projects: [] },
      { kind: "agent_activity", seq: 0, serverTime: TS, agentId: "m2:t3", activity: "thinking" },
    ]);
    const validated = await schema["~standard"].validate(validStream);
    expect("value" in validated).toBe(true);
    const received = await drainValidatedIterator(validated);
    expect(received).toHaveLength(2);

    const invalidStream = yieldEvents<unknown>([
      { kind: "agent_removed", seq: 0, serverTime: TS },
    ]);
    const invalidValidated = await schema["~standard"].validate(invalidStream);
    expect("value" in invalidValidated).toBe(true);
    await expect(drainValidatedIterator(invalidValidated)).rejects.toThrow(
      /Event iterator validation failed/u,
    );
  });
});
