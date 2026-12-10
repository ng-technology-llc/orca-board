import {
  compareAgentSummaries,
  type AgentSummary,
  type PlainTerminalSummary,
  type ProjectGroup,
  type ProjectId,
  type TerminalId,
} from "@orca-board/contract";
import type { TreeGuide } from "../shared/TerminalTreeParts.tsx";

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
  readonly subtreePlainCount: number;
}

export interface ProjectTreeSection {
  readonly project: ProjectGroup;
  readonly visibleRoots: readonly TerminalTreeNode[];
  readonly collapsedPlainRoots: readonly TerminalTreeNode[];
  readonly collapsedPlainCount: number;
  readonly waitingCount: number;
  readonly agentCount: number;
  readonly plainCount: number;
}

export type FlatTreeRow =
  | {
      readonly kind: "terminal";
      readonly key: string;
      readonly item: TerminalTreeItem;
      readonly depth: number;
      readonly guides: readonly TreeGuide[];
    }
  | {
      readonly kind: "plain_toggle";
      readonly key: string;
      readonly parentTerminalId: TerminalId;
      readonly count: number;
      readonly expanded: boolean;
      readonly depth: number;
      readonly guides: readonly TreeGuide[];
    };

function comparePlainTerminals(a: PlainTerminalSummary, b: PlainTerminalSummary): number {
  if (a.name !== b.name) return a.name < b.name ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function compareTreeItems(a: TerminalTreeItem, b: TerminalTreeItem): number {
  if (a.kind !== b.kind) return a.kind === "agent" ? -1 : 1;
  if (a.kind === "agent" && b.kind === "agent") return compareAgentSummaries(a.agent, b.agent);
  if (a.kind === "plain" && b.kind === "plain") return comparePlainTerminals(a.terminal, b.terminal);
  return 0;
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
  let plainCount = 0;
  for (const node of nodes) {
    terminalCount += node.subtreeTerminalCount;
    agentCount += node.subtreeAgentCount;
    waitingCount += node.subtreeWaitingCount;
    plainCount += node.subtreePlainCount;
    if (node.containsAgent) visible.push(node);
    else {
      collapsedPlain.push(node);
      collapsedPlainCount += node.subtreeTerminalCount;
    }
  }
  return { visible, collapsedPlain, collapsedPlainCount, terminalCount, agentCount, waitingCount, plainCount };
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
  const selfWaiting = item.kind === "agent" && item.agent.status === "waiting" ? 1 : 0;
  return {
    item, depth, containsAgent: subtreeAgentCount > 0,
    visibleChildren: s.visible, collapsedPlainChildren: s.collapsedPlain,
    collapsedPlainCount: s.collapsedPlainCount, subtreeTerminalCount: s.terminalCount + 1,
    subtreeAgentCount, subtreeWaitingCount: s.waitingCount + selfWaiting,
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
 * project. Cross-project children attach under their parent's project tree,
 * missing parents become roots in their own project, and cycles are broken
 * deterministically so every terminal appears exactly once.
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
      agentCount: s.agentCount, plainCount: s.plainCount,
    });
  }
  return sections;
}

const childGuide = (ancestors: readonly TreeGuide[], isLast: boolean): readonly TreeGuide[] => [
  ...ancestors, isLast ? "elbow" : "tee",
];

const nextAncestors = (ancestors: readonly TreeGuide[], isLast: boolean): readonly TreeGuide[] => [
  ...ancestors, isLast ? "blank" : "pipe",
];

function appendPlainSubtree(
  node: TerminalTreeNode,
  guides: readonly TreeGuide[],
  ancestors: readonly TreeGuide[],
  out: FlatTreeRow[],
): void {
  out.push({ kind: "terminal", key: `terminal-${node.item.terminalId}`, item: node.item, depth: node.depth, guides });
  const kids = node.collapsedPlainChildren;
  for (let i = 0; i < kids.length; i += 1) {
    const child = kids[i];
    if (child === undefined) continue;
    const isLast = i === kids.length - 1;
    appendPlainSubtree(child, childGuide(ancestors, isLast), nextAncestors(ancestors, isLast), out);
  }
}

function appendVisibleNode(
  node: TerminalTreeNode,
  guides: readonly TreeGuide[],
  ancestors: readonly TreeGuide[],
  expandedParentIds: ReadonlySet<TerminalId>,
  out: FlatTreeRow[],
): void {
  out.push({ kind: "terminal", key: `terminal-${node.item.terminalId}`, item: node.item, depth: node.depth, guides });
  const hasToggle = node.collapsedPlainChildren.length > 0;
  const expanded = hasToggle && expandedParentIds.has(node.item.terminalId);
  const expandedPlains = expanded ? node.collapsedPlainChildren : [];
  const totalSlots = node.visibleChildren.length + (hasToggle ? 1 : 0) + expandedPlains.length;
  let slot = 0;

  for (const child of node.visibleChildren) {
    const isLast = slot === totalSlots - 1;
    slot += 1;
    appendVisibleNode(child, childGuide(ancestors, isLast), nextAncestors(ancestors, isLast), expandedParentIds, out);
  }
  if (hasToggle) {
    const isLast = slot === totalSlots - 1;
    slot += 1;
    out.push({
      kind: "plain_toggle", key: `plain-toggle-${node.item.terminalId}`,
      parentTerminalId: node.item.terminalId, count: node.collapsedPlainCount,
      expanded, depth: node.depth + 1, guides: childGuide(ancestors, isLast),
    });
  }
  for (const child of expandedPlains) {
    const isLast = slot === totalSlots - 1;
    slot += 1;
    appendPlainSubtree(child, childGuide(ancestors, isLast), nextAncestors(ancestors, isLast), out);
  }
}

export function flattenVisibleTreeNodes(
  roots: readonly TerminalTreeNode[],
  expandedParentIds: ReadonlySet<TerminalId>,
): readonly FlatTreeRow[] {
  const rows: FlatTreeRow[] = [];
  for (const root of roots) appendVisibleNode(root, [], [], expandedParentIds, rows);
  return rows;
}

export function flattenPlainSubtreeNodes(
  roots: readonly TerminalTreeNode[],
): readonly FlatTreeRow[] {
  const rows: FlatTreeRow[] = [];
  for (const root of roots) appendPlainSubtree(root, [], [], rows);
  return rows;
}
