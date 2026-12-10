import type {
  AgentSummary,
  PlainTerminalSummary,
  ProjectGroup,
} from "@orca-board/contract";
import { expect, it } from "vitest";
import {
  buildTerminalTree,
  flattenPlainSubtreeNodes,
  flattenVisibleTreeNodes,
  type FlatTreeRow,
} from "./terminal-tree.ts";

function makeAgent(
  overrides: Partial<AgentSummary> & {
    readonly id: string;
    readonly name: string;
    readonly projectId: string;
  },
): AgentSummary {
  const base = {
    id: overrides.id,
    terminalId: overrides.terminalId ?? overrides.id,
    machineCode: "m1",
    machineLabel: null,
    projectId: overrides.projectId,
    name: overrides.name,
    provider: "claude_code" as const,
    statusSince: overrides.statusSince ?? "2026-12-09T09:00:00.000Z",
    activity: null,
    turnSeq: 1,
    parentTerminalId: overrides.parentTerminalId ?? null,
    roleLabel: overrides.roleLabel ?? null,
    groupLabel: overrides.groupLabel ?? null,
  };
  if (overrides.status === "waiting") {
    return { ...base, status: "waiting", waitingKind: overrides.waitingKind ?? "approval" };
  }
  return { ...base, status: overrides.status ?? "idle", waitingKind: null };
}

function makePlain(
  overrides: Partial<PlainTerminalSummary> & {
    readonly id: string;
    readonly name: string;
    readonly projectId: string;
  },
): PlainTerminalSummary {
  return {
    id: overrides.id,
    machineCode: "m1",
    machineLabel: null,
    projectId: overrides.projectId,
    name: overrides.name,
    command: overrides.command ?? "bash",
    title: overrides.title ?? null,
    startedAt: overrides.startedAt ?? "2026-12-09T09:00:00.000Z",
    parentTerminalId: overrides.parentTerminalId ?? null,
    roleLabel: overrides.roleLabel ?? null,
    groupLabel: overrides.groupLabel ?? null,
  };
}

function makeProject(
  id: string,
  name: string,
  agents: readonly AgentSummary[],
  terminals?: readonly PlainTerminalSummary[],
): ProjectGroup {
  return {
    kind: "local",
    id,
    machineCode: "m1",
    name,
    agents: [...agents],
    ...(terminals !== undefined && terminals.length > 0 ? { terminals: [...terminals] } : {}),
  };
}

function formatRows(rows: readonly FlatTreeRow[]): readonly string[] {
  return rows.map((r) =>
    r.kind === "terminal"
      ? `${r.item.terminalId}@${String(r.depth)}:${r.guides.join(",")}`
      : `toggle(${r.parentTerminalId},${String(r.count)})@${String(r.depth)}:${r.guides.join(",")}`,
  );
}

const ALPHA_ID = "local:m1:aaaaaaaaaaaaaaaa";
const BETA_ID = "local:m1:bbbbbbbbbbbbbbbb";

function makeMainProjects(): readonly ProjectGroup[] {
  return [
    makeProject(
      ALPHA_ID,
      "alpha-repo",
      [
        makeAgent({ id: "m1:t1", name: "lead", projectId: ALPHA_ID, roleLabel: "planner", groupLabel: "squad-a" }),
        makeAgent({ id: "m1:t2", name: "mid", projectId: ALPHA_ID, parentTerminalId: "m1:t1", roleLabel: "coder" }),
        makeAgent({ id: "m1:t3", name: "leaf", projectId: ALPHA_ID, parentTerminalId: "m1:t2" }),
      ],
      [makePlain({ id: "m1:t8", name: "idle-shell", projectId: ALPHA_ID, parentTerminalId: "m1:t1" })],
    ),
    makeProject(
      BETA_ID,
      "beta-repo",
      [
        makeAgent({ id: "m1:t4", name: "orphan", projectId: BETA_ID, parentTerminalId: "m1:t9", groupLabel: "squad-b" }),
        makeAgent({ id: "m1:t5", name: "cross", projectId: BETA_ID, parentTerminalId: "m1:t1" }),
        makeAgent({ id: "m1:t7", name: "hosted-ai", projectId: BETA_ID, parentTerminalId: "m1:t6" }),
      ],
      [
        makePlain({ id: "m1:t6", name: "host-shell", projectId: BETA_ID }),
        makePlain({ id: "m1:t11", name: "loose-shell", projectId: BETA_ID }),
      ],
    ),
  ];
}

it("builds multi-generation lineage, cross-project children, and dynamic child-toggle guides", () => {
  const sections = buildTerminalTree(makeMainProjects());
  expect(sections.map((s) => s.project.name)).toEqual(["alpha-repo", "beta-repo"]);
  const alpha = sections[0];
  expect(alpha?.agentCount).toBe(4);
  expect(alpha?.plainCount).toBe(1);
  expect(alpha?.collapsedPlainRoots).toHaveLength(0);

  const visibleRoots = alpha?.visibleRoots ?? [];
  expect(formatRows(flattenVisibleTreeNodes(visibleRoots, new Set()))).toEqual([
    "m1:t1@0:",
    "m1:t5@1:tee",
    "m1:t2@1:tee",
    "m1:t3@2:pipe,elbow",
    "toggle(m1:t1,1)@1:elbow",
  ]);
  expect(formatRows(flattenVisibleTreeNodes(visibleRoots, new Set(["m1:t1"])))).toEqual([
    "m1:t1@0:",
    "m1:t5@1:tee",
    "m1:t2@1:tee",
    "m1:t3@2:pipe,elbow",
    "toggle(m1:t1,1)@1:tee",
    "m1:t8@1:elbow",
  ]);
});

it("keeps orphans and AI-hosting plain terminals visible while collapsing plain-only roots", () => {
  const sections = buildTerminalTree(makeMainProjects());
  const beta = sections[1];
  expect(beta?.agentCount).toBe(2);
  expect(beta?.plainCount).toBe(2);
  expect(beta?.collapsedPlainCount).toBe(1);
  expect(formatRows(flattenVisibleTreeNodes(beta?.visibleRoots ?? [], new Set()))).toEqual([
    "m1:t4@0:",
    "m1:t6@0:",
    "m1:t7@1:elbow",
  ]);
  expect(formatRows(flattenPlainSubtreeNodes(beta?.collapsedPlainRoots ?? []))).toEqual([
    "m1:t11@0:",
  ]);
});

it("omits a project card when all of its terminals hang under another project", () => {
  const sections = buildTerminalTree([
    makeProject(ALPHA_ID, "alpha", [makeAgent({ id: "m1:t1", name: "root", projectId: ALPHA_ID })]),
    makeProject(BETA_ID, "beta", [makeAgent({ id: "m1:t2", name: "child", projectId: BETA_ID, parentTerminalId: "m1:t1" })]),
  ]);
  expect(sections.map((s) => s.project.name)).toEqual(["alpha"]);
  expect(sections[0]?.agentCount).toBe(2);
});

it("keeps multi-level plain ancestors visible when a grandchild is an AI", () => {
  const sections = buildTerminalTree([
    makeProject(
      ALPHA_ID,
      "alpha",
      [makeAgent({ id: "m1:t3", name: "deep-ai", projectId: ALPHA_ID, parentTerminalId: "m1:t2" })],
      [
        makePlain({ id: "m1:t1", name: "outer-shell", projectId: ALPHA_ID }),
        makePlain({ id: "m1:t2", name: "inner-shell", projectId: ALPHA_ID, parentTerminalId: "m1:t1" }),
      ],
    ),
  ]);
  expect(formatRows(flattenVisibleTreeNodes(sections[0]?.visibleRoots ?? [], new Set()))).toEqual([
    "m1:t1@0:",
    "m1:t2@1:elbow",
    "m1:t3@2:blank,elbow",
  ]);
  expect(sections[0]?.collapsedPlainRoots).toHaveLength(0);
});

it("counts and expands nested plain-only descendants under a collapsed plain root", () => {
  const sections = buildTerminalTree([
    makeProject(ALPHA_ID, "alpha", [], [
      makePlain({ id: "m1:p1", name: "shell-1", projectId: ALPHA_ID }),
      makePlain({ id: "m1:p2", name: "shell-2", projectId: ALPHA_ID, parentTerminalId: "m1:p1" }),
    ]),
  ]);
  expect(sections[0]?.collapsedPlainCount).toBe(2);
  expect(formatRows(flattenPlainSubtreeNodes(sections[0]?.collapsedPlainRoots ?? []))).toEqual([
    "m1:p1@0:",
    "m1:p2@1:elbow",
  ]);
});

it("breaks 2-node, self-loop, and tail-into-cycle loops deterministically without duplicates", () => {
  const sections = buildTerminalTree([
    makeProject(ALPHA_ID, "alpha", [
      makeAgent({ id: "m1:b", name: "loop-b", projectId: ALPHA_ID, parentTerminalId: "m1:a" }),
      makeAgent({ id: "m1:a", name: "loop-a", projectId: ALPHA_ID, parentTerminalId: "m1:b" }),
      makeAgent({ id: "m1:tail", name: "tail", projectId: ALPHA_ID, parentTerminalId: "m1:b" }),
      makeAgent({ id: "m1:self", name: "self-loop", projectId: ALPHA_ID, parentTerminalId: "m1:self" }),
    ]),
  ]);
  const rows = flattenVisibleTreeNodes(sections[0]?.visibleRoots ?? [], new Set());
  expect(formatRows(rows)).toEqual([
    "m1:a@0:",
    "m1:b@1:elbow",
    "m1:tail@2:blank,elbow",
    "m1:self@0:",
  ]);
});

it("sorts waiting agents before non-waiting agents and agents before plain terminals among siblings", () => {
  const sections = buildTerminalTree([
    makeProject(
      ALPHA_ID,
      "alpha",
      [
        makeAgent({ id: "m1:root", name: "root", projectId: ALPHA_ID }),
        makeAgent({ id: "m1:idle", name: "a-idle", projectId: ALPHA_ID, parentTerminalId: "m1:root", status: "idle" }),
        makeAgent({ id: "m1:wait", name: "z-wait", projectId: ALPHA_ID, parentTerminalId: "m1:root", status: "waiting" }),
        makeAgent({ id: "m1:sub-ai", name: "sub", projectId: ALPHA_ID, parentTerminalId: "m1:plain-host" }),
      ],
      [makePlain({ id: "m1:plain-host", name: "0-plain-host", projectId: ALPHA_ID, parentTerminalId: "m1:root" })],
    ),
  ]);
  const rows = flattenVisibleTreeNodes(sections[0]?.visibleRoots ?? [], new Set());
  expect(rows.map((r) => (r.kind === "terminal" ? r.item.terminalId : ""))).toEqual([
    "m1:root",
    "m1:wait",
    "m1:idle",
    "m1:plain-host",
    "m1:sub-ai",
  ]);
});
