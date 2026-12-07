import type { z } from "zod";

export function isAgentMachineReachable(agent: {
  readonly machineReachable?: boolean | undefined;
}): boolean {
  return agent.machineReachable !== false;
}

interface ReachableMachineItem {
  readonly machineCode: string;
  readonly machineReachable?: boolean | undefined;
}

interface ProjectGroupLike {
  readonly id: string;
  readonly agents: readonly ReachableMachineItem[];
  readonly terminals?: readonly ReachableMachineItem[] | undefined;
}

export function checkUniqueProjects(
  projects: readonly ProjectGroupLike[],
  ctx: z.RefinementCtx,
): void {
  const seenProjectIds = new Set<string>();
  for (let i = 0; i < projects.length; i += 1) {
    const project = projects[i];
    if (project === undefined) continue;
    if (seenProjectIds.has(project.id)) {
      ctx.addIssue({
        code: "custom",
        path: ["projects", i, "id"],
        message: "duplicate project id in list",
      });
    }
    seenProjectIds.add(project.id);
  }
}

function checkReachabilityItems(
  seenByMachine: Map<string, boolean>,
  projectIdx: number,
  field: "agents" | "terminals",
  items: readonly ReachableMachineItem[],
  ctx: z.RefinementCtx,
): void {
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (item === undefined) continue;
    const reachable = isAgentMachineReachable(item);
    const prev = seenByMachine.get(item.machineCode);
    if (prev === undefined) {
      seenByMachine.set(item.machineCode, reachable);
    } else if (prev !== reachable) {
      ctx.addIssue({
        code: "custom",
        path: ["projects", projectIdx, field, i, "machineReachable"],
        message:
          "all agents and terminals on the same machineCode must share machineReachable state",
      });
    }
  }
}

export function checkConsistentMachineReachability(
  projects: readonly ProjectGroupLike[],
  ctx: z.RefinementCtx,
): void {
  const seenByMachine = new Map<string, boolean>();
  for (let p = 0; p < projects.length; p += 1) {
    const project = projects[p];
    if (project === undefined) continue;
    checkReachabilityItems(seenByMachine, p, "agents", project.agents, ctx);
    if (project.terminals !== undefined) {
      checkReachabilityItems(
        seenByMachine,
        p,
        "terminals",
        project.terminals,
        ctx,
      );
    }
  }
}
