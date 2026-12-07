import {
  AGENT_STATUSES,
  type AgentStatus,
  type AgentSummary,
  type ProjectGroup,
  type ProjectSummary,
  type WaitingKind,
} from "@orca-board/contract";
import type { HerdrStatus, HerdrTerminal } from "../adapters/herdr-types.ts";

const NORMAL_SHUTDOWN_SIGNALS: ReadonlySet<number> = new Set([1, 2, 15]);
const NORMAL_SHUTDOWN_REASONS: ReadonlySet<string> = new Set([
  "server_stop",
  "host_shutdown",
  "stopped_by_restart",
]);
const MAX_ACTIVITY_LENGTH = 500;

export type ExitClassification = "normal" | "crashed";

export function classifyTerminalExit(terminal: {
  readonly exit_code?: number | null | undefined;
  readonly signal?: number | null | undefined;
  readonly reason?: string | null | undefined;
}): ExitClassification {
  const signal = terminal.signal ?? null;
  if (signal !== null) {
    return NORMAL_SHUTDOWN_SIGNALS.has(signal) ? "normal" : "crashed";
  }
  const exitCode = terminal.exit_code ?? null;
  if (exitCode !== null) {
    return exitCode === 0 ? "normal" : "crashed";
  }
  const reason = terminal.reason ?? null;
  if (reason !== null && NORMAL_SHUTDOWN_REASONS.has(reason)) {
    return "normal";
  }
  if (reason === "killed" || reason === "holder_lost" || reason === "signaled") {
    return "crashed";
  }
  return "normal";
}

function mapBlockedKindToWaitingKind(
  kind: string | null | undefined,
): WaitingKind {
  if (kind === "question") {
    return "answer";
  }
  if (kind === "auth") {
    return "login";
  }
  return "approval";
}

export type ComputedAgentStatus =
  | { readonly status: "waiting"; readonly waitingKind: WaitingKind }
  | {
      readonly status: Exclude<AgentStatus, "waiting">;
      readonly waitingKind: null;
    };

function computeLiveStatusFromReport(
  report: HerdrStatus,
  turn: number,
  readUpToTurn: number,
): ComputedAgentStatus {
  switch (report.state) {
    case "working":
      return { status: "working", waitingKind: null };
    case "blocked":
      return {
        status: "waiting",
        waitingKind: mapBlockedKindToWaitingKind(report.kind),
      };
    case "error":
      return { status: "error", waitingKind: null };
    case "idle":
      return { status: "idle", waitingKind: null };
    case "done": {
      const effectiveTurn = Math.max(turn, 1);
      return readUpToTurn < effectiveTurn
        ? { status: "new_reply", waitingKind: null }
        : { status: "idle", waitingKind: null };
    }
  }
}

export function computeLiveAgentStatus(params: {
  readonly status: HerdrStatus | null | undefined;
  readonly reported: boolean;
  readonly turn: number;
  readonly readUpToTurn: number;
}): ComputedAgentStatus {
  if (params.status !== null && params.status !== undefined) {
    return computeLiveStatusFromReport(
      params.status,
      params.turn,
      params.readUpToTurn,
    );
  }
  return params.reported
    ? { status: "idle", waitingKind: null }
    : { status: "unreported", waitingKind: null };
}

function normalizeOptionalText(raw: string | undefined): string | null {
  if (raw === undefined) {
    return null;
  }
  const collapsed = raw.replace(/\s+/gu, " ").trim();
  if (collapsed.length === 0) {
    return null;
  }
  return collapsed.length > MAX_ACTIVITY_LENGTH
    ? collapsed.slice(0, MAX_ACTIVITY_LENGTH)
    : collapsed;
}

/**
 * Extracts in-memory activity description from OSC 7501 status or terminal title.
 * Must remain strictly in memory (never written to SQLite or logs per ADR 0013).
 */
export function extractAgentActivity(terminal: HerdrTerminal): string | null {
  if (terminal.state === "finished") {
    return null;
  }
  const fromMsg = normalizeOptionalText(terminal.status?.msg);
  if (fromMsg !== null) {
    return fromMsg;
  }
  const fromStatusTitle = normalizeOptionalText(terminal.status?.title);
  if (fromStatusTitle !== null) {
    return fromStatusTitle;
  }
  return normalizeOptionalText(terminal.title);
}

export function extractAgentDisplayName(terminal: HerdrTerminal): string {
  const named = terminal.name?.trim();
  if (named !== undefined && named.length > 0) {
    return named.slice(0, 120);
  }
  const slashIdx = terminal.address.lastIndexOf("/");
  const fallback =
    slashIdx >= 0 ? terminal.address.slice(slashIdx + 1) : terminal.address;
  return fallback.slice(0, 120);
}

const STATUS_PRIORITY: Readonly<Record<AgentStatus, number>> = {
  waiting: AGENT_STATUSES.indexOf("waiting"),
  working: AGENT_STATUSES.indexOf("working"),
  new_reply: AGENT_STATUSES.indexOf("new_reply"),
  error: AGENT_STATUSES.indexOf("error"),
  idle: AGENT_STATUSES.indexOf("idle"),
  unreported: AGENT_STATUSES.indexOf("unreported"),
};

function compareAgentSummaries(a: AgentSummary, b: AgentSummary): number {
  const rankDiff = STATUS_PRIORITY[a.status] - STATUS_PRIORITY[b.status];
  if (rankDiff !== 0) {
    return rankDiff;
  }
  if (a.status === "waiting") {
    if (a.statusSince !== b.statusSince) {
      return a.statusSince < b.statusSince ? -1 : 1;
    }
  } else if (a.statusSince !== b.statusSince) {
    return a.statusSince > b.statusSince ? -1 : 1;
  }
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function groupAndSortAgents(
  projectsById: ReadonlyMap<string, ProjectSummary>,
  agents: readonly AgentSummary[],
): ProjectGroup[] {
  const buckets = new Map<string, AgentSummary[]>();
  for (const agent of agents) {
    const list = buckets.get(agent.projectId);
    if (list === undefined) {
      buckets.set(agent.projectId, [agent]);
    } else {
      list.push(agent);
    }
  }

  const groups: ProjectGroup[] = [];
  for (const [projectId, projectAgents] of buckets.entries()) {
    const project = projectsById.get(projectId);
    if (project === undefined || projectAgents.length === 0) {
      continue;
    }
    const sortedAgents = [...projectAgents].sort(compareAgentSummaries);
    if (project.kind === "remote_repo") {
      groups.push({
        kind: "remote_repo",
        id: project.id,
        machineCode: null,
        name: project.name,
        agents: sortedAgents,
      });
    } else {
      groups.push({
        kind: "local",
        id: project.id,
        machineCode: project.machineCode,
        name: project.name,
        agents: sortedAgents,
      });
    }
  }

  groups.sort((a, b) => {
    const topA = a.agents[0];
    const topB = b.agents[0];
    if (topA !== undefined && topB !== undefined) {
      const rankDiff =
        STATUS_PRIORITY[topA.status] - STATUS_PRIORITY[topB.status];
      if (rankDiff !== 0) {
        return rankDiff;
      }
    }
    if (a.name !== b.name) {
      return a.name < b.name ? -1 : 1;
    }
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });

  return groups;
}
