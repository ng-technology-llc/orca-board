import type { RoleKind } from "@orca-board/contract";
import type { RoleToolPolicy } from "./types.ts";

const READ_ONLY_CLAUDE: RoleToolPolicy["claude"] = {
  tools: ["Read", "Glob", "Grep", "Bash"],
  disallowedTools: ["Edit", "Write", "NotebookEdit"],
  permissionMode: "default",
  allow: ["Read", "Glob", "Grep", "Bash(orca *)"],
  deny: ["Edit", "Write", "NotebookEdit"],
};

const READ_ONLY_AGY: RoleToolPolicy["agy"] = {
  tools: ["read_file", "find_by_name", "grep_search", "run_command"],
  allow: ["command(orca *)"],
  deny: ["write_file", "edit_file"],
  agentMode: "",
  toolPermission: "request-review",
};

const VERIFIER_CLAUDE: RoleToolPolicy["claude"] = {
  tools: ["Read", "Glob", "Grep", "Edit", "Write", "Bash"],
  disallowedTools: ["NotebookEdit"],
  permissionMode: "default",
  allow: [
    "Read",
    "Glob",
    "Grep",
    "Edit",
    "Write",
    "Bash(orca *)",
    "Bash(pnpm test*)",
    "Bash(pnpm run test*)",
  ],
  deny: ["Bash(git push*)"],
};

const VERIFIER_AGY: RoleToolPolicy["agy"] = {
  tools: ["read_file", "find_by_name", "grep_search", "write_file", "edit_file", "run_command"],
  allow: [
    "write_file",
    "edit_file",
    "command(orca *)",
    "command(pnpm test*)",
    "command(pnpm run test*)",
  ],
  deny: ["command(git push*)"],
  agentMode: "",
  toolPermission: "request-review",
};

const WORKER_CLAUDE: RoleToolPolicy["claude"] = {
  tools: ["Read", "Glob", "Grep", "Edit", "Write", "Bash"],
  disallowedTools: [],
  permissionMode: "acceptEdits",
  allow: ["Read", "Glob", "Grep", "Edit", "Write", "Bash(orca *)", "Bash(git *)", "Bash(pnpm *)"],
  deny: ["Bash(git push --force*)"],
};

const WORKER_AGY: RoleToolPolicy["agy"] = {
  tools: ["read_file", "find_by_name", "grep_search", "write_file", "edit_file", "run_command"],
  allow: ["command(orca *)", "command(git *)", "command(pnpm *)"],
  deny: ["command(git push --force*)"],
  agentMode: "",
  toolPermission: "auto",
};

export const ROLE_TOOL_POLICIES: Readonly<Record<RoleKind, RoleToolPolicy>> = {
  liaison: {
    role: "liaison",
    description: "Project liaison coordinating with the owner via orca CLI.",
    claude: READ_ONLY_CLAUDE,
    agy: READ_ONLY_AGY,
  },
  planner: {
    role: "planner",
    description: "Work-group planner writing plans, acceptance criteria, and sub-tasks.",
    claude: READ_ONLY_CLAUDE,
    agy: READ_ONLY_AGY,
  },
  worker: {
    role: "worker",
    description: "Sub-task worker implementing scoped changes inside its own repository copy.",
    claude: WORKER_CLAUDE,
    agy: WORKER_AGY,
  },
  verifier: {
    role: "verifier",
    description: "Independent verifier authoring acceptance tests and judging evidence.",
    claude: VERIFIER_CLAUDE,
    agy: VERIFIER_AGY,
  },
  auditor: {
    role: "auditor",
    description: "Independent auditor checking execution against the approved plan and owner goal.",
    claude: READ_ONLY_CLAUDE,
    agy: READ_ONLY_AGY,
  },
  plan_reviewer: {
    role: "plan_reviewer",
    description: "Cross-provider blind reviewer inspecting plans before owner approval.",
    claude: READ_ONLY_CLAUDE,
    agy: READ_ONLY_AGY,
  },
  diagnostician: {
    role: "diagnostician",
    description: "Diagnostician investigating stalled or tripped work groups.",
    claude: READ_ONLY_CLAUDE,
    agy: READ_ONLY_AGY,
  },
  panel_reviewer: {
    role: "panel_reviewer",
    description: "Independent flagship panel reviewer analyzing repeated audit failures.",
    claude: READ_ONLY_CLAUDE,
    agy: READ_ONLY_AGY,
  },
  panel_synthesizer: {
    role: "panel_synthesizer",
    description: "Cross-provider synthesizer reconciling panel review consensus and divergences.",
    claude: READ_ONLY_CLAUDE,
    agy: READ_ONLY_AGY,
  },
};

export function getRoleToolPolicy(role: RoleKind): RoleToolPolicy {
  return ROLE_TOOL_POLICIES[role];
}
