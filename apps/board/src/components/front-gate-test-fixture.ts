import {
  FrontGateBlockedItemSchema,
  GetIsolationStatusOutputSchema,
  ListFrontGateBlockedOutputSchema,
  Segment6BoardEventSchema,
  parseJson,
  type FrontGateBlockedItem,
  type GetIsolationStatusOutput,
  type Segment6BoardEvent,
  type SubscribeEventsInput,
} from "@orca-board/contract";
import { z } from "zod";
import type { EventStreamAdapter } from "../event-stream.ts";
import { QueueStream } from "./board-seg3-test-fixture.ts";

export const XSS_LOCATION_PAYLOAD = `<img src=x onerror="window.__fgXss=1">src/app.ts:42`;
export const FP_PRIVATE_WORD = "1".repeat(64);
const FP_SECRET = "2".repeat(64);
const FP_POLICY = "3".repeat(64);
const FIXTURE_REPO_ID = "repo:1111111111111111";

function buildAgentFixture(params: {
  readonly id: string;
  readonly machineCode: "m1" | "m2" | "m3";
  readonly machineLabel: string | null;
  readonly name: string;
  readonly provider: "claude_code" | "agy";
  readonly status: "working" | "idle";
  readonly statusSince: string;
  readonly activity: string | null;
  readonly isolationMode?: "owner_account_manual" | "owner_account_degraded" | "ai_account";
}) {
  return {
    ...params,
    terminalId: params.id,
    projectId: FIXTURE_REPO_ID,
    waitingKind: null,
    turnSeq: 1,
  };
}

export function makeFrontGateBoardSnapshot(): Segment6BoardEvent {
  return Segment6BoardEventSchema.parse({
    kind: "snapshot",
    seq: 1,
    serverTime: "2026-12-07T10:10:00.000Z",
    reason: "initial",
    projects: [
      {
        kind: "remote_repo",
        id: FIXTURE_REPO_ID,
        machineCode: null,
        name: "alpha-web",
        agents: [
          buildAgentFixture({
            id: "m1:t1", machineCode: "m1", machineLabel: null, name: "manual-claude",
            provider: "claude_code", status: "working", statusSince: "2026-12-07T10:00:00.000Z",
            activity: "Manual run", isolationMode: "owner_account_manual",
          }),
          buildAgentFixture({
            id: "m1:t2", machineCode: "m1", machineLabel: null, name: "degraded-worker",
            provider: "agy", status: "idle", statusSince: "2026-12-07T10:02:00.000Z",
            activity: null, isolationMode: "owner_account_degraded",
          }),
          buildAgentFixture({
            id: "m1:t5", machineCode: "m1", machineLabel: null, name: "m1-ai-worker",
            provider: "claude_code", status: "working", statusSince: "2026-12-07T10:02:30.000Z",
            activity: "Local AI account", isolationMode: "ai_account",
          }),
          buildAgentFixture({
            id: "m2:t3", machineCode: "m2", machineLabel: "orca-ai", name: "isolated-worker",
            provider: "claude_code", status: "working", statusSince: "2026-12-07T10:03:00.000Z",
            activity: "Isolated run", isolationMode: "ai_account",
          }),
          buildAgentFixture({
            id: "m3:t4", machineCode: "m3", machineLabel: "remote-box", name: "remote-unlabeled",
            provider: "claude_code", status: "working", statusSince: "2026-12-07T10:03:30.000Z",
            activity: "Remote manual run",
          }),
        ],
      },
    ],
  });
}

export function makeDefaultBlockedItems(): FrontGateBlockedItem[] {
  const shared = {
    status: "pending", projectId: "repo:1111111111111111",
    actorKind: "role", actorLabel: "worker (m2:t3)",
    approvedAt: null, approvedBy: null, consumedAt: null,
  } as const;
  return [
    FrontGateBlockedItemSchema.parse({
      ...shared, id: "fgb:allowable001", createdAt: "2026-12-07T10:08:00.000Z",
      channel: "git_push", action: "git_push", targetSummary: "feat/98-board-blocked",
      contentFingerprint: FP_PRIVATE_WORD, allowable: true,
      findings: [
        { category: "private_word", location: XSS_LOCATION_PAYLOAD, allowable: true },
        { category: "owner_quote", location: "commit:deadbeef:message", allowable: true },
      ],
    }),
    FrontGateBlockedItemSchema.parse({
      ...shared, id: "fgb:secret000002", createdAt: "2026-12-07T10:07:00.000Z",
      channel: "github_write", action: "issue_comment", targetSummary: "acme/alpha#98",
      contentFingerprint: FP_SECRET, allowable: false,
      findings: [{ category: "secret", location: "body:line 5", allowable: false }],
    }),
    FrontGateBlockedItemSchema.parse({
      ...shared, id: "fgb:policy000003", createdAt: "2026-12-07T10:06:00.000Z",
      channel: "git_push", action: "git_push", targetSummary: "main",
      contentFingerprint: FP_POLICY, allowable: false,
      findings: [{ category: "git_protected_branch", location: "refs/heads/main", allowable: false }],
    }),
  ];
}

export function makeIsolationStatus(
  mode: "no_ai_account" | "self_check_failed" | "isolated",
): GetIsolationStatusOutput {
  if (mode === "isolated") {
    return GetIsolationStatusOutputSchema.parse({
      serverTime: "2026-12-07T10:10:00.000Z", overallState: "isolated",
      machines: [{ machineCode: "m2", machineLabel: "orca-ai", state: "isolated", checkedAt: "2026-12-07T10:09:00.000Z", failedChecks: [], dispatchHalted: false }],
    });
  }
  if (mode === "self_check_failed") {
    return GetIsolationStatusOutputSchema.parse({
      serverTime: "2026-12-07T10:10:00.000Z", overallState: "self_check_failed",
      machines: [{
        machineCode: "m2", machineLabel: "orca-ai", state: "self_check_failed",
        checkedAt: "2026-12-07T10:09:00.000Z",
        failedChecks: [
          { checkCode: "owner_home_access" },
          { checkCode: "loopback_firewall_bypass", params: { port: 47130, networkFamily: "ipv4" } },
        ],
        dispatchHalted: true,
      }],
    });
  }
  return GetIsolationStatusOutputSchema.parse({
    serverTime: "2026-12-07T10:10:00.000Z", overallState: "no_ai_account",
    machines: [{ machineCode: "m1", machineLabel: null, state: "no_ai_account", checkedAt: null, failedChecks: [], dispatchHalted: false }],
  });
}

export interface FakeFrontGateServerState {
  blockedItems: FrontGateBlockedItem[];
  isolationStatus: GetIsolationStatusOutput;
  listCalls: Array<{ readonly status: string | null }>;
  isolationCalls: number;
  approveCalls: Array<{ readonly blockId: string; readonly body: unknown }>;
  isolationFailureStatus?: number | null;
  isolationFailCount?: number;
  nextApproveError?: {
    readonly status: number;
    readonly code: string;
    readonly data: Record<string, unknown>;
  } | null;
  holdNextApprove?: (() => Promise<void>) | null;
}

function jsonRes(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

async function handleApproveRequest(
  req: Request,
  blockId: string,
  state: FakeFrontGateServerState,
): Promise<Response> {
  const body = parseJson(await req.text(), z.unknown());
  state.approveCalls.push({ blockId, body });
  if (state.holdNextApprove !== undefined && state.holdNextApprove !== null) {
    const waitFn = state.holdNextApprove;
    state.holdNextApprove = null;
    await waitFn();
  }
  if (state.nextApproveError !== undefined && state.nextApproveError !== null) {
    const err = state.nextApproveError;
    state.nextApproveError = null;
    return jsonRes({ defined: true, status: err.status, code: err.code, message: err.code, data: err.data }, err.status);
  }
  const existing = state.blockedItems.find((i) => i.id === blockId);
  if (existing === undefined) {
    return jsonRes({
      defined: true, status: 404, code: "FRONT_GATE_BLOCK_NOT_FOUND", message: "FRONT_GATE_BLOCK_NOT_FOUND",
      data: { params: { blockId }, retryable: false, aiHint: "verify_front_gate_block_id" },
    }, 404);
  }
  const updated = FrontGateBlockedItemSchema.parse({
    ...existing, status: "approved", approvedAt: "2026-12-07T10:11:00.000Z", approvedBy: "owner",
  });
  state.blockedItems = state.blockedItems.map((item) => (item.id === blockId ? updated : item));
  return jsonRes({ item: updated });
}

function handleIsolationRequest(state: FakeFrontGateServerState): Response {
  state.isolationCalls += 1;
  if ((state.isolationFailCount ?? 0) > 0) {
    state.isolationFailCount = (state.isolationFailCount ?? 1) - 1;
    return new Response("Service Unavailable", { status: state.isolationFailureStatus ?? 503 });
  }
  if (state.isolationFailureStatus !== undefined && state.isolationFailureStatus !== null) {
    return new Response("Service Unavailable", { status: state.isolationFailureStatus });
  }
  return jsonRes(state.isolationStatus);
}

export function createFakeFrontGateFetch(state: FakeFrontGateServerState): typeof globalThis.fetch {
  return async (input, init) => {
    const req = input instanceof Request ? input : new Request(input, init);
    const url = new URL(req.url);
    const path = decodeURIComponent(url.pathname);
    if (path === "/api/questions" && req.method === "GET") {
      return jsonRes({ serverTime: "2026-12-07T10:10:00.000Z", totalCount: 0, questions: [], groups: [] });
    }
    if (path === "/api/front-gate/isolation" && req.method === "GET") {
      return handleIsolationRequest(state);
    }
    if (path === "/api/front-gate/blocked" && req.method === "GET") {
      const statusParam = url.searchParams.get("status");
      state.listCalls.push({ status: statusParam });
      const pendingCount = state.blockedItems.filter((i) => i.status === "pending").length;
      const items = statusParam === "all"
        ? state.blockedItems
        : state.blockedItems.filter((i) => i.status === (statusParam ?? "pending"));
      return jsonRes(ListFrontGateBlockedOutputSchema.parse({ serverTime: "2026-12-07T10:10:00.000Z", pendingCount, items }));
    }
    const approveMatch = /^\/api\/front-gate\/blocked\/([^/]+)\/approve$/u.exec(path);
    if (approveMatch !== null && req.method === "POST") {
      return handleApproveRequest(req, approveMatch[1] ?? "", state);
    }
    if (path.endsWith("/conversation")) {
      return jsonRes({
        agentId: "m1:t1",
        blocks: [],
        conversationSeq: 0,
        hasMoreOlder: false,
        hasPreviousSessions: false,
        isCurrentSession: true,
        mode: "empty",
        olderCursor: null,
        serverTime: "2026-12-07T10:10:00.000Z",
        sessionId: null,
      });
    }
    return new Response("Not Found", { status: 404 });
  };
}

export class ControllableFrontGateStream {
  public streams: Array<QueueStream<Segment6BoardEvent>> = [];
  public calls: Array<{ readonly input: SubscribeEventsInput; readonly lastEventId: string | undefined }> = [];

  createAdapter(): EventStreamAdapter {
    return {
      subscribeEvents: (input, options) => {
        this.calls.push({ input, lastEventId: options.lastEventId });
        const stream = new QueueStream<Segment6BoardEvent>();
        this.streams.push(stream);
        return Promise.resolve(stream.toIterable(options.signal));
      },
    };
  }
}
