import { eventIterator } from "@orpc/contract";
import { describe, expect, it } from "vitest";
import {
  BoardEventSchema,
  SubscribeEventsInputSchema,
  type BoardEvent,
} from "./index.ts";

const TS = "2026-12-06T12:34:56.789Z";
const GH_PROJECT_ID = "gh:ng-technology-llc/orca-board";
const LOCAL_M1_PROJECT_ID = "local:m1:a1b2c3d4";

const SAMPLE_LOCAL_AGENT = {
  id: "m1:t3",
  terminalId: "m1:t3",
  machineCode: "m1",
  projectId: GH_PROJECT_ID,
  name: "worker-1",
  provider: "agy",
  status: "working",
  waitingKind: null,
  statusSince: TS,
  activity: "editing contract",
  turnSeq: 1,
} as const;

const SAMPLE_REMOTE_AGENT = {
  id: "box:t3",
  terminalId: "box:t3",
  machineCode: "box",
  projectId: GH_PROJECT_ID,
  name: "worker-remote",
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
    expect(SubscribeEventsInputSchema.safeParse({ afterSeq: -1 }).success).toBe(
      false,
    );
    expect(
      SubscribeEventsInputSchema.safeParse({ afterSeq: 1.5 }).success,
    ).toBe(false);
    expect(
      SubscribeEventsInputSchema.safeParse({ afterSeq: "42" }).success,
    ).toBe(false);
    expect(
      SubscribeEventsInputSchema.safeParse({ afterSeq: 1, unknown: true })
        .success,
    ).toBe(false);
  });
});

const VALID_BOARD_EVENTS: readonly unknown[] = [
  {
    kind: "snapshot",
    seq: 0,
    serverTime: TS,
    reason: "initial",
    projects: [],
  },
  {
    kind: "snapshot",
    seq: 10,
    serverTime: TS,
    reason: "resync",
    projects: [
      {
        kind: "github_repo",
        id: GH_PROJECT_ID,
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
      kind: "github_repo",
      id: GH_PROJECT_ID,
      machineCode: null,
      name: "orca-board",
    },
    agent: SAMPLE_REMOTE_AGENT,
  },
  {
    kind: "agent_removed",
    seq: 12,
    serverTime: TS,
    agentId: "box:t3",
    projectId: GH_PROJECT_ID,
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
    agentId: "box:t3",
    activity: "running vitest",
  },
  {
    kind: "agent_activity",
    seq: 13,
    serverTime: TS,
    agentId: "box:t3",
    activity: null,
  },
];

const INVALID_BOARD_EVENTS: readonly unknown[] = [
  {
    kind: "agent_upserted",
    seq: 0,
    serverTime: TS,
    project: {
      kind: "github_repo",
      id: GH_PROJECT_ID,
      machineCode: null,
      name: "orca-board",
    },
    agent: SAMPLE_LOCAL_AGENT,
  },
  {
    kind: "agent_upserted",
    seq: 1,
    serverTime: TS,
    project: {
      kind: "github_repo",
      id: "gh:ng-technology-llc/other-repo",
      machineCode: null,
      name: "other-repo",
    },
    agent: SAMPLE_LOCAL_AGENT,
  },
  {
    kind: "agent_removed",
    seq: 1,
    serverTime: TS,
    agentId: "box:t3",
    projectId: LOCAL_M1_PROJECT_ID,
  },
  {
    kind: "agent_removed",
    seq: 0,
    serverTime: TS,
    agentId: "box:t3",
    projectId: GH_PROJECT_ID,
  },
  {
    kind: "agent_activity",
    seq: 1,
    serverTime: TS,
    agentId: "t3",
    activity: "bare id rejected",
  },
  {
    kind: "agent_activity",
    seq: 1,
    serverTime: TS,
    agentId: "box:t3",
    activity: "",
  },
  {
    kind: "unknown_event",
    seq: 1,
    serverTime: TS,
  },
];

describe("BoardEventSchema variants", () => {
  it("accepts multi-machine snapshot, agent_upserted, agent_removed, and agent_activity", () => {
    for (const event of VALID_BOARD_EVENTS) {
      expect(BoardEventSchema.safeParse(event).success).toBe(true);
    }
  });

  it("rejects zero seq, cross-machine local removal, bare ids, and empty activity", () => {
    for (const event of INVALID_BOARD_EVENTS) {
      expect(BoardEventSchema.safeParse(event).success).toBe(false);
    }
  });
});

async function* yieldEvents<T>(
  items: readonly T[],
): AsyncGenerator<T, void, void> {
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
      {
        kind: "snapshot",
        seq: 0,
        serverTime: TS,
        reason: "initial",
        projects: [],
      },
      {
        kind: "agent_activity",
        seq: 0,
        serverTime: TS,
        agentId: "box:t3",
        activity: "thinking",
      },
    ]);

    const validated = await schema["~standard"].validate(validStream);
    expect("value" in validated).toBe(true);
    const received = await drainValidatedIterator(validated);
    expect(received).toHaveLength(2);
    expect(received[0]?.kind).toBe("snapshot");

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
