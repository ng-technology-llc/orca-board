import {
  compareAgentSummaries,
  comparePlainTerminalSummaries,
  type AgentId,
  type AgentSummary,
  type PlainTerminalSummary,
  type ProjectGroup,
  type ProjectId,
  type TerminalId,
} from "@orca-board/contract";

type TerminalTreeItem =
  | {
      readonly kind: "agent";
      readonly terminalId: TerminalId;
      readonly projectId: ProjectId;
      readonly parentTerminalId: TerminalId | null;
      readonly agent: AgentSummary;
    }
  | {
      readonly kind: "plain";
      readonly terminalId: TerminalId;
      readonly projectId: ProjectId;
      readonly parentTerminalId: TerminalId | null;
      readonly terminal: PlainTerminalSummary;
    };

export interface TerminalTreeNode {
  readonly item: TerminalTreeItem;
  readonly depth: number;
  readonly containsAgent: boolean;
  readonly visibleChildren: readonly TerminalTreeNode[];
  readonly collapsedPlainChildren: readonly TerminalTreeNode[];
  readonly collapsedPlainCount: number;
  readonly subtreeTerminalCount: number;
  readonly subtreeAgentCount: number;
  readonly subtreeWaitingCount: number;
  readonly earliestWaitingSince: string | null;
  readonly subtreePlainCount: number;
}

export interface ProjectTreeSection {
  readonly project: ProjectGroup;
  readonly visibleRoots: readonly TerminalTreeNode[];
  readonly collapsedPlainRoots: readonly TerminalTreeNode[];
  readonly collapsedPlainCount: number;
  readonly waitingCount: number;
  readonly earliestWaitingSince: string | null;
  readonly agentCount: number;
  readonly plainCount: number;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function minTimestamp(a: string | null, b: string | null): string | null {
  if (a === null) return b;
  if (b === null) return a;
  return a <= b ? a : b;
}

function compareTreeItems(a: TerminalTreeItem, b: TerminalTreeItem): number {
  if (a.kind !== b.kind) return a.kind === "agent" ? -1 : 1;
  if (a.kind === "agent" && b.kind === "agent") return compareAgentSummaries(a.agent, b.agent);
  if (a.kind === "plain" && b.kind === "plain") {
    return comparePlainTerminalSummaries(a.terminal, b.terminal);
  }
  return 0;
}

function compareProjectTreeSections(a: ProjectTreeSection, b: ProjectTreeSection): number {
  const aWaiting = a.earliestWaitingSince !== null;
  const bWaiting = b.earliestWaitingSince !== null;
  if (aWaiting !== bWaiting) return aWaiting ? -1 : 1;
  if (
    a.earliestWaitingSince !== null &&
    b.earliestWaitingSince !== null &&
    a.earliestWaitingSince !== b.earliestWaitingSince
  ) {
    return compareText(a.earliestWaitingSince, b.earliestWaitingSince);
  }
  const nameDiff = compareText(a.project.name, b.project.name);
  return nameDiff !== 0 ? nameDiff : compareText(a.project.id, b.project.id);
}

function collectItems(projects: readonly ProjectGroup[]): Map<TerminalId, TerminalTreeItem> {
  const itemsById = new Map<TerminalId, TerminalTreeItem>();
  for (const project of projects) {
    for (const agent of project.agents) {
      itemsById.set(agent.terminalId, {
        kind: "agent", terminalId: agent.terminalId, projectId: agent.projectId,
        parentTerminalId: agent.parentTerminalId, agent,
      });
    }
    for (const terminal of project.terminals ?? []) {
      if (itemsById.has(terminal.id)) continue;
      itemsById.set(terminal.id, {
        kind: "plain", terminalId: terminal.id, projectId: terminal.projectId,
        parentTerminalId: terminal.parentTerminalId, terminal,
      });
    }
  }
  return itemsById;
}

function pickCycleRoot(
  cycleIds: readonly TerminalId[],
  itemsById: ReadonlyMap<TerminalId, TerminalTreeItem>,
): TerminalId | null {
  let best: TerminalTreeItem | null = null;
  for (const id of cycleIds) {
    const item = itemsById.get(id);
    if (item !== undefined && (best === null || compareTreeItems(item, best) < 0)) best = item;
  }
  return best === null ? null : best.terminalId;
}

function breakCycleFrom(
  startId: TerminalId,
  parents: Map<TerminalId, TerminalId | null>,
  state: Map<TerminalId, 0 | 1 | 2>,
  itemsById: ReadonlyMap<TerminalId, TerminalTreeItem>,
): void {
  const path: TerminalId[] = [];
  const pathIndex = new Map<TerminalId, number>();
  let current: TerminalId | null = startId;
  while (current !== null && (state.get(current) ?? 0) === 0) {
    pathIndex.set(current, path.length);
    path.push(current);
    state.set(current, 1);
    current = parents.get(current) ?? null;
  }
  if (current !== null && state.get(current) === 1) {
    const rootId = pickCycleRoot(path.slice(pathIndex.get(current) ?? 0), itemsById);
    if (rootId !== null) parents.set(rootId, null);
  }
  for (const id of path) state.set(id, 2);
}

function resolveEffectiveParents(
  itemsById: ReadonlyMap<TerminalId, TerminalTreeItem>,
): Map<TerminalId, TerminalId | null> {
  const parents = new Map<TerminalId, TerminalId | null>();
  for (const [id, item] of itemsById) {
    const pid = item.parentTerminalId;
    parents.set(id, pid !== null && pid !== id && itemsById.has(pid) ? pid : null);
  }
  const state = new Map<TerminalId, 0 | 1 | 2>();
  for (const id of itemsById.keys()) {
    if ((state.get(id) ?? 0) === 0) breakCycleFrom(id, parents, state, itemsById);
  }
  return parents;
}

function partitionNodes(nodes: readonly TerminalTreeNode[]) {
  const visible: TerminalTreeNode[] = [];
  const collapsedPlain: TerminalTreeNode[] = [];
  let collapsedPlainCount = 0;
  let terminalCount = 0;
  let agentCount = 0;
  let waitingCount = 0;
  let earliestWaitingSince: string | null = null;
  let plainCount = 0;
  for (const node of nodes) {
    terminalCount += node.subtreeTerminalCount;
    agentCount += node.subtreeAgentCount;
    waitingCount += node.subtreeWaitingCount;
    earliestWaitingSince = minTimestamp(earliestWaitingSince, node.earliestWaitingSince);
    plainCount += node.subtreePlainCount;
    if (node.containsAgent) visible.push(node);
    else {
      collapsedPlain.push(node);
      collapsedPlainCount += node.subtreeTerminalCount;
    }
  }
  return {
    visible, collapsedPlain, collapsedPlainCount,
    terminalCount, agentCount, waitingCount, earliestWaitingSince, plainCount,
  };
}

function buildNode(
  id: TerminalId,
  depth: number,
  itemsById: ReadonlyMap<TerminalId, TerminalTreeItem>,
  childrenByParent: ReadonlyMap<TerminalId, readonly TerminalId[]>,
): TerminalTreeNode {
  const item = itemsById.get(id);
  if (item === undefined) throw new Error(`Missing terminal tree item: ${id}`);
  const children = (childrenByParent.get(id) ?? [])
    .map((childId) => buildNode(childId, depth + 1, itemsById, childrenByParent))
    .sort((a, b) => compareTreeItems(a.item, b.item));
  const s = partitionNodes(children);
  const subtreeAgentCount = s.agentCount + (item.kind === "agent" ? 1 : 0);
  const isWaiting = item.kind === "agent" && item.agent.status === "waiting";
  const selfWaitingSince = isWaiting ? item.agent.statusSince : null;
  return {
    item, depth, containsAgent: subtreeAgentCount > 0,
    visibleChildren: s.visible, collapsedPlainChildren: s.collapsedPlain,
    collapsedPlainCount: s.collapsedPlainCount, subtreeTerminalCount: s.terminalCount + 1,
    subtreeAgentCount, subtreeWaitingCount: s.waitingCount + (isWaiting ? 1 : 0),
    earliestWaitingSince: minTimestamp(s.earliestWaitingSince, selfWaitingSince),
    subtreePlainCount: s.plainCount + (item.kind === "plain" ? 1 : 0),
  };
}

function indexTreeEdges(itemsById: ReadonlyMap<TerminalId, TerminalTreeItem>): {
  readonly childrenByParent: ReadonlyMap<TerminalId, readonly TerminalId[]>;
  readonly rootsByProject: ReadonlyMap<ProjectId, readonly TerminalId[]>;
} {
  const effectiveParents = resolveEffectiveParents(itemsById);
  const childrenByParent = new Map<TerminalId, TerminalId[]>();
  const rootsByProject = new Map<ProjectId, TerminalId[]>();
  for (const [id, item] of itemsById) {
    const parentId = effectiveParents.get(id) ?? null;
    const map = parentId === null ? rootsByProject : childrenByParent;
    const key = parentId === null ? item.projectId : parentId;
    const list = map.get(key);
    if (list === undefined) map.set(key, [id]);
    else list.push(id);
  }
  return { childrenByParent, rootsByProject };
}

/**
 * Builds the board-wide "who spawned whom" terminal forest grouped by root
 * project and ordered by post-tree waiting status (oldest waiting first, then
 * project name/id). Cross-project children attach under their parent's project
 * tree, missing parents become roots in their own project, and cycles are
 * broken deterministically so every terminal appears exactly once.
 */
export function buildTerminalTree(
  projects: readonly ProjectGroup[],
): readonly ProjectTreeSection[] {
  const itemsById = collectItems(projects);
  const { childrenByParent, rootsByProject } = indexTreeEdges(itemsById);
  const sections: ProjectTreeSection[] = [];
  for (const project of projects) {
    const rootIds = rootsByProject.get(project.id);
    if (rootIds === undefined || rootIds.length === 0) continue;
    const roots = rootIds
      .map((id) => buildNode(id, 0, itemsById, childrenByParent))
      .sort((a, b) => compareTreeItems(a.item, b.item));
    const s = partitionNodes(roots);
    sections.push({
      project, visibleRoots: s.visible, collapsedPlainRoots: s.collapsedPlain,
      collapsedPlainCount: s.collapsedPlainCount, waitingCount: s.waitingCount,
      earliestWaitingSince: s.earliestWaitingSince, agentCount: s.agentCount,
      plainCount: s.plainCount,
    });
  }
  sections.sort(compareProjectTreeSections);
  return sections;
}

export type TreeSelectionTarget =
  | { readonly kind: "agent"; readonly agentId: AgentId }
  | { readonly kind: "terminal"; readonly terminalId: TerminalId };

function nodeContainsSelection(
  node: TerminalTreeNode,
  target: TreeSelectionTarget,
): boolean {
  if (target.kind === "agent" && node.item.kind === "agent") {
    if (node.item.agent.id === target.agentId) return true;
  } else if (target.kind === "terminal" && node.item.kind === "plain") {
    if (node.item.terminal.id === target.terminalId) return true;
  }
  return (
    node.visibleChildren.some((child) => nodeContainsSelection(child, target)) ||
    node.collapsedPlainChildren.some((child) => nodeContainsSelection(child, target))
  );
}

export function findProjectIdForSelection(
  sections: readonly ProjectTreeSection[],
  target: TreeSelectionTarget,
): ProjectId | null {
  for (const section of sections) {
    if (
      section.visibleRoots.some((node) => nodeContainsSelection(node, target)) ||
      section.collapsedPlainRoots.some((node) => nodeContainsSelection(node, target))
    ) {
      return section.project.id;
    }
  }
  return null;
}
