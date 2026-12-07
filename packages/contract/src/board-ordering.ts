import type { AgentSummary, ProjectGroup, ProjectSummary } from "./schemas.ts";

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareAgentSummaries(
  a: AgentSummary,
  b: AgentSummary,
): number {
  const aWaiting = a.status === "waiting";
  const bWaiting = b.status === "waiting";
  if (aWaiting !== bWaiting) {
    return aWaiting ? -1 : 1;
  }
  if (aWaiting && bWaiting && a.statusSince !== b.statusSince) {
    return compareText(a.statusSince, b.statusSince);
  }
  const nameDiff = compareText(a.name, b.name);
  if (nameDiff !== 0) {
    return nameDiff;
  }
  return compareText(a.id, b.id);
}

export function compareProjectGroups(a: ProjectGroup, b: ProjectGroup): number {
  const topA = a.agents[0];
  const topB = b.agents[0];
  const aWaiting = topA?.status === "waiting";
  const bWaiting = topB?.status === "waiting";
  if (aWaiting !== bWaiting) {
    return aWaiting ? -1 : 1;
  }
  if (
    topA?.status === "waiting" &&
    topB?.status === "waiting" &&
    topA.statusSince !== topB.statusSince
  ) {
    return compareText(topA.statusSince, topB.statusSince);
  }
  const nameDiff = compareText(a.name, b.name);
  if (nameDiff !== 0) {
    return nameDiff;
  }
  return compareText(a.id, b.id);
}

function buildProjectGroup(
  project: ProjectSummary,
  sortedAgents: AgentSummary[],
): ProjectGroup {
  if (project.kind === "remote_repo") {
    return {
      kind: "remote_repo",
      id: project.id,
      machineCode: null,
      name: project.name,
      agents: sortedAgents,
    };
  }
  return {
    kind: "local",
    id: project.id,
    machineCode: project.machineCode,
    name: project.name,
    agents: sortedAgents,
  };
}

/**
 * Shared display ordering for backend snapshots and board realtime updates:
 * waiting agents come first (oldest waiting first) and projects with waiting
 * agents sort ahead of others; non-waiting projects and rows keep stable
 * name/id order so frequent working/new_reply/idle transitions never cause
 * cards or rows to jump around.
 */
export function groupAndSortProjectAgents(
  projectsById: ReadonlyMap<string, ProjectSummary>,
  agents: Iterable<AgentSummary>,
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
    groups.push(
      buildProjectGroup(project, [...projectAgents].sort(compareAgentSummaries)),
    );
  }
  groups.sort(compareProjectGroups);
  return groups;
}
