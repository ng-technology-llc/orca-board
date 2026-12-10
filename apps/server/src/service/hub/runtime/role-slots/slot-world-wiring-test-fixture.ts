// #259 验收用：模拟环境的接线小件（看板桩、中枢外部口、按名字改写对象方法的代理）。
import {
  LOCAL_MACHINE_CODE, MachineCodeSchema, RemoteRepoProjectIdSchema, TerminalIdSchema, WorkGroupIdSchema,
  type AgentId, type ProjectId, type WorkGroupId,
} from "@orca-board/contract";
import type { BoardService } from "../../../board-service.ts";
import type { HubExternalSnapshotPort, HubFactProbePort } from "../../hub-types.ts";
import type { FakeHerdr } from "./fake-herdr-test-fixture.ts";

const NOW_ISO = "2026-12-07T15:00:00.000Z";

export const PROJECT_ID: ProjectId = RemoteRepoProjectIdSchema.parse("repo:0123456789abcdef01234567");
export const WORK_GROUP_ID: WorkGroupId = WorkGroupIdSchema.parse("m1:wg-259");

/** 只改写 overrides 里点到名字的成员，其余原样转给 target（方法绑回 target）。 */
export function withOverrides<T extends object>(target: T, overrides: Readonly<Record<string, unknown>>): T {
  return new Proxy(target, {
    get: (obj, prop) => {
      if (typeof prop === "string" && prop in overrides) return overrides[prop];
      const value: unknown = Reflect.get(obj, prop);
      if (typeof value !== "function") return value;
      const bound: unknown = value.bind(obj);
      return bound;
    },
  });
}

export function buildBoardStub(herdr: FakeHerdr): BoardService {
  return {
    start: () => Promise.resolve(),
    stop: () => Promise.resolve(),
    listAgents: () => ({ serverTime: NOW_ISO, latestSeq: 0, projects: [] }),
    listMachineStates: () => [],
    pollMachinesOnce: () => Promise.resolve(),
    pruneExpiredCrashesOnce: () => undefined,
    markAgentRead: () => ({ ok: false, code: "AGENT_NOT_FOUND" }),
    readTerminalScreen: () => Promise.resolve({ ok: false, code: "TERMINAL_NOT_FOUND", terminalId: "m1:t0" }),
    watchTerminalScreen: () => Promise.resolve({ ok: false, code: "TERMINAL_NOT_FOUND", terminalId: "m1:t0" }),
    getTerminalRuntime: () => null,
    notifyConversationUpdated: () => undefined,
    notifyQuestionsChanged: () => undefined,
    onAgentLifecycleChange: () => () => undefined,
    subscribeEvents: async function* () {
      await Promise.resolve();
      yield* [];
    },
    getAgentRuntime: (agentId: AgentId) => {
      const term = herdr.findByAgentId(agentId);
      if (term === null) return null;
      const machineCode = MachineCodeSchema.parse(LOCAL_MACHINE_CODE);
      return {
        summary: {
          id: agentId, terminalId: TerminalIdSchema.parse(agentId), machineCode, machineLabel: null,
          projectId: PROJECT_ID, name: "role", parentTerminalId: null, roleLabel: null, groupLabel: null, provider: "claude_code", status: "idle", waitingKind: null,
          statusSince: NOW_ISO, activity: null, turnSeq: 1,
        },
        project: { kind: "remote_repo", id: PROJECT_ID, machineCode: null, name: "orca-board" },
        hcAddress: term.address,
        machineInfo: { machineCode, hcMachineName: null, machineConnected: true },
        terminal: herdr.toHerdrTerminal(term),
      };
    },
  };
}

export function buildHubPorts(
  herdr: FakeHerdr,
  now: () => Date,
): { readonly factProbe: HubFactProbePort; readonly externalSnapshot: HubExternalSnapshotPort } {
  let seq = 100;
  return {
    factProbe: {
      probeAgentFacts: (params) => {
        const term = herdr.findByAgentId(params.agentId);
        if (term === null) {
          return Promise.resolve({ status: "missing", statusChangedAtMs: null, processAlive: false, screenDigest: null, conversationLastWriteMs: null });
        }
        const nowMs = now().getTime();
        return Promise.resolve({ status: "idle", statusChangedAtMs: nowMs, processAlive: true, screenDigest: "scr", conversationLastWriteMs: nowMs });
      },
    },
    externalSnapshot: {
      fetchHerdrSnapshot: () => {
        seq += 1;
        const terminals = herdr.alive().map((term) => ({
          agentId: herdr.agentIdOf(term), terminalId: TerminalIdSchema.parse(herdr.agentIdOf(term)),
          status: "idle" as const, busy: false, alive: true, turn: 0, statusChangedAtMs: now().getTime(),
        }));
        return Promise.resolve({ seq, terminals });
      },
      fetchGitHubSnapshot: () => Promise.resolve([]),
    },
  };
}
