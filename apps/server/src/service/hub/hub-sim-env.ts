import { DatabaseSync } from "node:sqlite";
import type {
  AgentId,
  AgentStatus,
  ProjectId,
  RoleKind,
  TerminalId,
  WorkGroupId,
} from "@orca-board/contract";
import {
  AgentIdSchema,
  ProjectIdSchema,
  TerminalIdSchema,
  WorkGroupIdSchema,
} from "@orca-board/contract";
import type { ServerLogger } from "../../adapters/logger.ts";
import { runSqliteMigrations } from "../../adapters/sqlite-migrations.ts";
import type { HubService } from "./hub-service-types.ts";
import type {
  HubHerdrTerminalSnapshot,
  HubStuckFactSnapshot,
  HubTimerHandle,
  HubTimerScheduler,
} from "./hub-types.ts";

export interface ScheduledTimer {
  readonly id: number;
  readonly dueMs: number;
  readonly callback: () => void;
  cancelled: boolean;
}

export class SimClock implements HubTimerScheduler {
  private nowMs: number;
  private nextTimerId = 1;
  private timers: ScheduledTimer[] = [];
  totalScheduled = 0;

  constructor(initialIso = "2026-12-07T00:00:00.000Z") {
    this.nowMs = Date.parse(initialIso);
  }

  now(): Date {
    return new Date(this.nowMs);
  }

  nowMsValue(): number {
    return this.nowMs;
  }

  scheduleOnce(delayMs: number, callback: () => void): HubTimerHandle {
    const id = this.nextTimerId;
    this.nextTimerId += 1;
    this.totalScheduled += 1;
    const entry: ScheduledTimer = {
      id,
      dueMs: this.nowMs + Math.max(0, Math.floor(delayMs)),
      callback,
      cancelled: false,
    };
    this.timers.push(entry);
    return {
      cancel: () => {
        entry.cancelled = true;
      },
    };
  }

  activeTimers(): readonly ScheduledTimer[] {
    return this.timers.filter((t) => !t.cancelled);
  }

  clearAll(): void {
    for (const t of this.timers) t.cancelled = true;
    this.timers = [];
  }

  advanceBy(deltaMs: number): readonly ScheduledTimer[] {
    this.nowMs += Math.max(0, Math.floor(deltaMs));
    const due: ScheduledTimer[] = [];
    const remaining: ScheduledTimer[] = [];
    for (const t of this.timers) {
      if (t.cancelled) continue;
      if (t.dueMs <= this.nowMs) due.push(t);
      else remaining.push(t);
    }
    this.timers = remaining;
    due.sort((a, b) => (a.dueMs !== b.dueMs ? a.dueMs - b.dueMs : a.id - b.id));
    return due;
  }
}

export interface FakeTerminalState {
  readonly agentId: AgentId;
  readonly terminalId: TerminalId;
  status: AgentStatus;
  busy: boolean;
  alive: boolean;
  turn: number;
  statusChangedAtMs: number;
  screenDigest: string;
  conversationLastWriteMs: number;
  readonly readWakeIds: Set<string>;
}

export interface FakeGitHubWorkItem {
  readonly projectId: ProjectId;
  readonly workGroupId: WorkGroupId;
  readonly issueNumber: number;
  prNumber: number | null;
  headSha: string | null;
  ciStatus: "pending" | "passed" | "failed" | "unknown";
  prMerged: boolean;
}

export interface SimFaultState {
  failHerdrSnapshot: boolean;
  failGitHubSnapshot: boolean;
  failDispatchWake: boolean;
  deferDispatchWake: boolean;
  deliverWireThenCrashBeforeConfirm: boolean;
  failStopRole: boolean;
  failFactProbe: boolean;
  failWorkGroupCallback: boolean;
}

export interface SimIds {
  readonly projectId: ProjectId;
  readonly wg1: WorkGroupId;
  readonly wg2: WorkGroupId;
  readonly worker1: AgentId;
  readonly worker2: AgentId;
  readonly verifier1: AgentId;
  readonly auditor1: AgentId;
  readonly diagnostician1: AgentId;
  readonly planner1: AgentId;
  readonly liaison1: AgentId;
}

export const SIM_IDS: SimIds = {
  projectId: ProjectIdSchema.parse("repo:0123456789abcdef01234567"),
  wg1: WorkGroupIdSchema.parse("m1:wgsim01"),
  wg2: WorkGroupIdSchema.parse("m1:wgsim02"),
  worker1: AgentIdSchema.parse("m1:simw1"),
  worker2: AgentIdSchema.parse("m1:simw2"),
  verifier1: AgentIdSchema.parse("m1:simv1"),
  auditor1: AgentIdSchema.parse("m1:sima1"),
  diagnostician1: AgentIdSchema.parse("m1:simd1"),
  planner1: AgentIdSchema.parse("m1:simp1"),
  liaison1: AgentIdSchema.parse("m1:siml1"),
};

export function createSilentSimLogger(): ServerLogger {
  const noop = (): void => {
    // Intentional silent logger for high-speed simulation runs.
  };
  return {
    operation: noop,
    usage: noop,
    info: noop,
    warn: noop,
    error: noop,
    debug: noop,
    registerRemoteMachines: noop,
    getDroppedCount: () => 0,
  };
}

let cachedTemplateDbBytes: Uint8Array | null = null;

export function createClonedMigratedDb(): DatabaseSync {
  if (cachedTemplateDbBytes === null) {
    const template = new DatabaseSync(":memory:");
    template.exec("PRAGMA foreign_keys = ON");
    runSqliteMigrations({
      db: template,
      dbFile: ":memory:",
      backupsDir: "/unused",
      now: () => new Date("2026-12-07T00:00:00.000Z"),
    });
    cachedTemplateDbBytes = template.serialize();
    template.close();
  }
  const db = new DatabaseSync(":memory:");
  db.deserialize(cachedTemplateDbBytes);
  db.exec("PRAGMA foreign_keys = ON");
  return db;
}

export function cloneDbAcrossCrash(previous: DatabaseSync, keepPreviousOpen = false): DatabaseSync {
  const bytes = previous.serialize();
  if (!keepPreviousOpen) previous.close();
  const next = new DatabaseSync(":memory:");
  next.deserialize(bytes);
  next.exec("PRAGMA foreign_keys = ON");
  return next;
}

export function makeTerminalState(agentId: AgentId, nowMs: number, status: AgentStatus = "idle"): FakeTerminalState {
  const suffix = agentId.split(":")[1] ?? "t1";
  return {
    agentId,
    terminalId: TerminalIdSchema.parse(agentId),
    status,
    busy: status === "working",
    alive: true,
    turn: 0,
    statusChangedAtMs: nowMs,
    screenDigest: `scr:${suffix}:0`,
    conversationLastWriteMs: nowMs,
    readWakeIds: new Set<string>(),
  };
}

export function toHerdrSnapshot(term: FakeTerminalState): HubHerdrTerminalSnapshot {
  return {
    agentId: term.agentId,
    terminalId: term.terminalId,
    status: term.status,
    busy: term.busy,
    alive: term.alive,
    turn: term.turn,
    statusChangedAtMs: term.statusChangedAtMs,
  };
}

export function toFactSnapshot(term: FakeTerminalState | undefined): HubStuckFactSnapshot {
  if (term === undefined || !term.alive) {
    return {
      status: "missing",
      statusChangedAtMs: null,
      processAlive: false,
      screenDigest: null,
      conversationLastWriteMs: null,
    };
  }
  return {
    status: term.status,
    statusChangedAtMs: term.statusChangedAtMs,
    processAlive: term.alive,
    screenDigest: term.screenDigest,
    conversationLastWriteMs: term.conversationLastWriteMs,
  };
}

export function createDefaultFaultState(): SimFaultState {
  return {
    failHerdrSnapshot: false,
    failGitHubSnapshot: false,
    failDispatchWake: false,
    deferDispatchWake: false,
    deliverWireThenCrashBeforeConfirm: false,
    failStopRole: false,
    failFactProbe: false,
    failWorkGroupCallback: false,
  };
}

export function seedSimHubEntities(hub: HubService, terminals: ReadonlyMap<AgentId, FakeTerminalState>): void {
  hub.initWorkGroup({ workGroupId: SIM_IDS.wg1, projectId: SIM_IDS.projectId, issueNumber: 101, track: "full", initialState: "executing" });
  hub.initWorkGroup({ workGroupId: SIM_IDS.wg2, projectId: SIM_IDS.projectId, issueNumber: 102, track: "full", initialState: "executing" });
  hub.initSubTask({ workGroupId: SIM_IDS.wg1, issueNumber: 101, projectId: SIM_IDS.projectId, initialState: "working" });
  hub.initLiaison(SIM_IDS.projectId);
  const bindings: ReadonlyArray<readonly [AgentId, WorkGroupId | null, number | null, RoleKind]> = [
    [SIM_IDS.worker1, SIM_IDS.wg1, 101, "worker"],
    [SIM_IDS.verifier1, SIM_IDS.wg1, 101, "verifier"],
    [SIM_IDS.auditor1, SIM_IDS.wg1, 101, "auditor"],
    [SIM_IDS.diagnostician1, SIM_IDS.wg1, 101, "diagnostician"],
    [SIM_IDS.planner1, SIM_IDS.wg1, 101, "planner"],
    [SIM_IDS.worker2, SIM_IDS.wg2, 102, "worker"],
    [SIM_IDS.liaison1, null, null, "liaison"],
  ];
  for (const [agentId, workGroupId, issueNumber, role] of bindings) {
    hub.registerRole({
      agentId, terminalId: terminals.get(agentId)?.terminalId ?? null,
      projectId: SIM_IDS.projectId, workGroupId, issueNumber, role,
    });
  }
}
