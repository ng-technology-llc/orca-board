import type fc from "fast-check";
import type { AgentId, HubTriggerEvent } from "@orca-board/contract";
import { SIM_IDS } from "./hub-sim-env.ts";
import { HubSimWorld, SIM_LIMITS, SIM_SLOTS } from "./hub-sim-driver.ts";
import {
  DEFAULT_HUB_RULES,
  buildRoleSlotKey,
  buildRuleScopeKey,
  buildWakeLockKey,
  matchHubRules,
} from "./hub-wake-rules.ts";

export interface HubSimModel {
  step: number;
  eventCounter: number;
  alarmArmed: boolean;
}

function resolveCurrentAgentId(w: HubSimWorld, fallbackAgentId: AgentId): AgentId {
  const byFallback = w.terminals.get(fallbackAgentId);
  if (byFallback !== undefined && byFallback.alive) return fallbackAgentId;
  if (fallbackAgentId === SIM_IDS.worker1) {
    return w.repo.getRole(SIM_SLOTS.wg1Worker)?.agentId ?? fallbackAgentId;
  }
  return fallbackAgentId;
}

async function runCommandWithCrashPoint(
  w: HubSimWorld,
  crashAfterCommit: number | null,
  work: () => Promise<void>,
): Promise<void> {
  if (crashAfterCommit !== null) w.crashController.armAfterCommits(crashAfterCommit);
  await w.runWithKillRecovery(work);
  w.crashController.disarm();
  w.faults.deliverWireThenCrashBeforeConfirm = false;
  w.assertAllInvariants();
}

function recordExpectedEventMatches(params: {
  readonly w: HubSimWorld;
  readonly eventId: string;
  readonly wgId: typeof SIM_IDS.wg1;
  readonly issue: number;
  readonly trigger: HubTriggerEvent;
  readonly subjectKey: string;
}): void {
  if (params.w.shadow.isWorkGroupQueueHaltedOrDisbanded(params.wgId)) return;
  const effectiveState = params.w.shadow.getProjectedWorkGroupState(params.wgId);
  if (effectiveState === null) return;
  const wgTrack = params.w.repo.getWorkGroup(params.wgId)?.track;
  for (const rule of matchHubRules(DEFAULT_HUB_RULES, "work_group", effectiveState, params.trigger, wgTrack)) {
    if (rule.targetRole === null) continue;
    const scopeKey = buildRuleScopeKey({
      scope: rule.counterScope, projectId: SIM_IDS.projectId,
      workGroupId: params.wgId, issueNumber: params.issue, targetRole: rule.targetRole,
    });
    if (rule.maxTriggerCount !== null && params.w.repo.getRuleTriggerCount(scopeKey, rule.ruleId) >= rule.maxTriggerCount) {
      continue;
    }
    const lockKey = buildWakeLockKey({ ruleId: rule.ruleId, scopeKey, subjectKey: params.subjectKey });
    const roleSlotKey = buildRoleSlotKey({
      projectId: SIM_IDS.projectId, workGroupId: params.wgId, issueNumber: params.issue, role: rule.targetRole,
    });
    params.w.expectedEvents.push({
      eventId: params.eventId, projectId: SIM_IDS.projectId, workGroupId: params.wgId,
      scopeKey, lockKey, roleSlotKey, ruleId: rule.ruleId,
    });
  }
}

export class SimEventCmd implements fc.AsyncCommand<HubSimModel, HubSimWorld> {
  private readonly trigger: HubTriggerEvent;
  private readonly wgIndex: 1 | 2;
  private readonly subjectNum: number;
  private readonly crashAfterCommit: number | null;
  private readonly crashAfterWire: boolean;

  constructor(
    trigger: HubTriggerEvent,
    wgIndex: 1 | 2,
    subjectNum: number,
    crashAfterCommit: number | null = null,
    crashAfterWire = false,
  ) {
    this.trigger = trigger;
    this.wgIndex = wgIndex;
    this.subjectNum = subjectNum;
    this.crashAfterCommit = crashAfterCommit;
    this.crashAfterWire = crashAfterWire;
  }

  check(): boolean { return true; }

  async run(m: HubSimModel, w: HubSimWorld): Promise<void> {
    m.step += 1;
    m.eventCounter += 1;
    const wgId = this.wgIndex === 1 ? SIM_IDS.wg1 : SIM_IDS.wg2;
    const issue = this.wgIndex === 1 ? 101 : 102;
    const eventId = `sim:ev:${String(m.eventCounter)}`;
    const subjectKey = `${String(500 + this.wgIndex)}:s${String(this.subjectNum)}`;

    recordExpectedEventMatches({ w, eventId, wgId, issue, trigger: this.trigger, subjectKey });
    if (this.crashAfterWire) w.faults.deliverWireThenCrashBeforeConfirm = true;
    await runCommandWithCrashPoint(w, this.crashAfterCommit, async () => {
      await w.hub.handleEvent({
        eventId, triggerEvent: this.trigger, projectId: SIM_IDS.projectId,
        workGroupId: wgId, issueNumber: issue, subjectKey,
      });
    });
  }

  toString(): string {
    return `SimEvent(${this.trigger}, wg${String(this.wgIndex)}, s${String(this.subjectNum)}, kill@${String(this.crashAfterCommit)}, wireKill=${String(this.crashAfterWire)})`;
  }
}

async function runTerminalSignalCmd(
  m: HubSimModel,
  w: HubSimWorld,
  fallbackAgentId: AgentId,
  crashAfterCommit: number | null,
  applyAndEmit: (agentId: AgentId, term: NonNullable<ReturnType<HubSimWorld["terminals"]["get"]>>) => Promise<void>,
): Promise<void> {
  m.step += 1;
  const agentId = resolveCurrentAgentId(w, fallbackAgentId);
  const term = w.terminals.get(agentId);
  if (term === undefined || !term.alive) return;
  await runCommandWithCrashPoint(w, crashAfterCommit, () => applyAndEmit(agentId, term));
}

export class SimTerminalStatusCmd implements fc.AsyncCommand<HubSimModel, HubSimWorld> {
  private readonly agentId: AgentId;
  private readonly nextStatus: "idle" | "working" | "waiting";
  private readonly crashAfterCommit: number | null;

  constructor(agentId: AgentId, nextStatus: "idle" | "working" | "waiting", crashAfterCommit: number | null = null) {
    this.agentId = agentId;
    this.nextStatus = nextStatus;
    this.crashAfterCommit = crashAfterCommit;
  }

  check(): boolean { return true; }

  run(m: HubSimModel, w: HubSimWorld): Promise<void> {
    return runTerminalSignalCmd(m, w, this.agentId, this.crashAfterCommit, async (agentId, term) => {
      const wasWorking = term.status === "working";
      term.status = this.nextStatus;
      term.busy = this.nextStatus === "working";
      term.statusChangedAtMs = w.clock.nowMsValue();
      await w.emitLiveSignal({
        kind: "status", agentId, terminalId: term.terminalId,
        status: this.nextStatus, busy: term.busy, statusChangedAtMs: term.statusChangedAtMs,
      });
      if (wasWorking && this.nextStatus === "idle") {
        await w.emitLiveSignal({ kind: "turn", agentId, terminalId: term.terminalId, turn: term.turn });
      }
    });
  }

  toString(): string { return `SimStatus(${this.agentId} -> ${this.nextStatus}, kill@${String(this.crashAfterCommit)})`; }
}

export class SimBypassTurnCmd implements fc.AsyncCommand<HubSimModel, HubSimWorld> {
  private readonly agentId: AgentId;
  private readonly crashAfterCommit: number | null;
  constructor(agentId: AgentId, crashAfterCommit: number | null = null) {
    this.agentId = agentId;
    this.crashAfterCommit = crashAfterCommit;
  }
  check(): boolean { return true; }

  run(m: HubSimModel, w: HubSimWorld): Promise<void> {
    return runTerminalSignalCmd(m, w, this.agentId, this.crashAfterCommit, (agentId, term) => {
      term.turn += 1;
      return w.emitLiveSignal({ kind: "turn", agentId, terminalId: term.terminalId, turn: term.turn });
    });
  }

  toString(): string { return `SimBypassTurn(${this.agentId}, kill@${String(this.crashAfterCommit)})`; }
}

export class SimFaultToggleCmd implements fc.AsyncCommand<HubSimModel, HubSimWorld> {
  private readonly kind: "wake" | "defer" | "stop" | "probe" | "github" | "clear";
  constructor(kind: "wake" | "defer" | "stop" | "probe" | "github" | "clear") { this.kind = kind; }
  check(): boolean { return true; }

  async run(m: HubSimModel, w: HubSimWorld): Promise<void> {
    m.step += 1;
    if (this.kind === "clear") {
      w.faults.failDispatchWake = false;
      w.faults.deferDispatchWake = false;
      w.faults.failStopRole = false;
      w.faults.failFactProbe = false;
      w.faults.failGitHubSnapshot = false;
      w.faults.failHerdrSnapshot = false;
      await w.advanceClockAndRunTimers(2_000);
    } else if (this.kind === "wake") { w.faults.failDispatchWake = !w.faults.failDispatchWake; }
    else if (this.kind === "defer") { w.faults.deferDispatchWake = !w.faults.deferDispatchWake; }
    else if (this.kind === "stop") { w.faults.failStopRole = !w.faults.failStopRole; }
    else if (this.kind === "probe") { w.faults.failFactProbe = !w.faults.failFactProbe; }
    else { w.faults.failGitHubSnapshot = !w.faults.failGitHubSnapshot; }
    w.assertAllInvariants();
  }

  toString(): string { return `SimFault(${this.kind})`; }
}

export class SimAlarmTickCmd implements fc.AsyncCommand<HubSimModel, HubSimWorld> {
  private readonly advanceMs: number;
  private readonly makeProgress: boolean;
  private readonly crashAfterCommit: number | null;
  constructor(advanceMs: number, makeProgress: boolean, crashAfterCommit: number | null = null) {
    this.advanceMs = advanceMs;
    this.makeProgress = makeProgress;
    this.crashAfterCommit = crashAfterCommit;
  }
  check(): boolean { return true; }

  async run(m: HubSimModel, w: HubSimWorld): Promise<void> {
    m.step += 1;
    if (!m.alarmArmed) {
      m.alarmArmed = true;
      w.hub.armTaskAlarm({
        alarmKey: "alarm:sim:wg1", projectId: SIM_IDS.projectId,
        workGroupId: SIM_IDS.wg1, issueNumber: 101, roleSlotKey: SIM_SLOTS.wg1Worker,
      });
    }
    if (this.makeProgress) {
      const currentW1 = w.terminals.get(resolveCurrentAgentId(w, SIM_IDS.worker1));
      if (currentW1 !== undefined && currentW1.alive) {
        currentW1.screenDigest = `scr:simw1:${String(m.step)}`;
        currentW1.conversationLastWriteMs = w.clock.nowMsValue() + this.advanceMs;
      }
    }
    await runCommandWithCrashPoint(w, this.crashAfterCommit, async () => {
      await w.advanceClockAndRunTimers(this.advanceMs);
    });
  }

  toString(): string { return `SimAlarmTick(${String(this.advanceMs)}ms, prog=${String(this.makeProgress)}, kill@${String(this.crashAfterCommit)})`; }
}

export class SimReconnectCmd implements fc.AsyncCommand<HubSimModel, HubSimWorld> {
  private readonly failOnce: boolean;
  private readonly crashAfterCommit: number | null;
  constructor(failOnce: boolean, crashAfterCommit: number | null = null) {
    this.failOnce = failOnce;
    this.crashAfterCommit = crashAfterCommit;
  }
  check(): boolean { return true; }

  async run(m: HubSimModel, w: HubSimWorld): Promise<void> {
    m.step += 1;
    await runCommandWithCrashPoint(w, this.crashAfterCommit, async () => {
      if (this.failOnce) {
        w.faults.failHerdrSnapshot = true;
        await w.hub.reconcileAfterReconnect().catch((err: unknown) => ({ ok: false, err }));
        w.faults.failHerdrSnapshot = false;
      }
      await w.hub.reconcileAfterReconnect();
    });
  }

  toString(): string { return `SimReconnect(failOnce=${String(this.failOnce)}, kill@${String(this.crashAfterCommit)})`; }
}

export class SimResetBreakerCmd implements fc.AsyncCommand<HubSimModel, HubSimWorld> {
  private readonly crashAfterCommit: number | null;
  constructor(crashAfterCommit: number | null = null) { this.crashAfterCommit = crashAfterCommit; }
  check(): boolean { return true; }

  async run(m: HubSimModel, w: HubSimWorld): Promise<void> {
    m.step += 1;
    await runCommandWithCrashPoint(w, this.crashAfterCommit, async () => {
      await w.hub.resetRoleBreaker({ roleSlotKey: SIM_SLOTS.wg1Worker });
    });
  }

  toString(): string { return `SimResetBreaker(wg1Worker, kill@${String(this.crashAfterCommit)})`; }
}

export async function verifyFinalLiveness(world: HubSimWorld): Promise<void> {
  world.crashController.disarm();
  world.faults.failHerdrSnapshot = false;
  world.faults.failGitHubSnapshot = false;
  world.faults.failDispatchWake = false;
  world.faults.deferDispatchWake = false;
  world.faults.failStopRole = false;
  world.faults.failFactProbe = false;
  world.faults.deliverWireThenCrashBeforeConfirm = false;
  world.failConfirmWakeRead = false;

  await world.hub.reconcileAfterReconnect();
  await world.advanceClockAndRunTimers(SIM_LIMITS.stuckAlarmMs + 5_000);
  world.assertAllInvariants();
  world.assertFinalLiveness();
}
