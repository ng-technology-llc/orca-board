import { eventIterator } from "@orpc/contract";
import { describe, expect, it } from "vitest";
import {
  BoardEventSchema,
  SubscribeEventsInputSchema,
  type BoardEvent,
} from "./index.ts";

const TS = "2026-12-06T12:34:56.789Z";

const SAMPLE_AGENT = {
  id: "m1:agent-1",
  terminalId: "m1:term-1",
  machineCode: "m1",
  projectId: "m1:proj-orca",
  name: "worker-1",
  provider: "agy",
  status: "working",
  waitingKind: null,
  statusSince: TS,
  activity: "editing contract",
  turnSeq: 1,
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
        id: "m1:proj-orca",
        machineCode: "m1",
        name: "orca-board",
        agents: [SAMPLE_AGENT],
      },
    ],
  },
  {
    kind: "agent_upserted",
    seq: 11,
    serverTime: TS,
    project: {
      id: "m1:proj-orca",
      machineCode: "m1",
      name: "orca-board",
    },
    agent: SAMPLE_AGENT,
  },
  {
    kind: "agent_removed",
    seq: 12,
    serverTime: TS,
    agentId: "m1:agent-1",
    projectId: "m1:proj-orca",
  },
  {
    kind: "agent_activity",
    seq: 12,
    serverTime: TS,
    agentId: "m1:agent-1",
    activity: "running vitest",
  },
  {
    kind: "agent_activity",
    seq: 12,
    serverTime: TS,
    agentId: "m1:agent-1",
    activity: null,
  },
];

const INVALID_BOARD_EVENTS: readonly unknown[] = [
  {
    kind: "agent_upserted",
    seq: 0,
    serverTime: TS,
    project: { id: "m1:proj-orca", machineCode: "m1", name: "orca-board" },
    agent: SAMPLE_AGENT,
  },
  {
    kind: "agent_upserted",
    seq: 1,
    serverTime: TS,
    project: { id: "m1:proj-other", machineCode: "m1", name: "other" },
    agent: SAMPLE_AGENT,
  },
  {
    kind: "agent_removed",
    seq: 0,
    serverTime: TS,
    agentId: "m1:agent-1",
    projectId: "m1:proj-orca",
  },
  {
    kind: "agent_activity",
    seq: 1,
    serverTime: TS,
    agentId: "m1:agent-1",
    activity: "",
  },
  {
    kind: "unknown_event",
    seq: 1,
    serverTime: TS,
  },
];

describe("BoardEventSchema variants", () => {
  it("accepts snapshot, agent_upserted, agent_removed, and agent_activity", () => {
    for (const event of VALID_BOARD_EVENTS) {
      expect(BoardEventSchema.safeParse(event).success).toBe(true);
    }
  });

  it("rejects zero seq on durable events, mismatched projects, and empty activity", () => {
    for (const event of INVALID_BOARD_EVENTS) {
      expect(BoardEventSchema.safeParse(event).success).toBe(false);
    }
  });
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
        agentId: "m1:agent-1",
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
