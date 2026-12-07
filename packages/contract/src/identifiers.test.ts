import { describe, expect, it } from "vitest";
import {
  AgentIdSchema,
  GitHubProjectIdSchema,
  LocalProjectIdSchema,
  MachineCodeSchema,
  ProjectIdSchema,
  TerminalIdSchema,
  extractLocalProjectMachineCode,
  extractMachineCode,
  isProjectCompatibleWithMachine,
  isScopedToMachine,
} from "./index.ts";

const GH_PROJECT_ID = "gh:ng-technology-llc/orca-board";
const LOCAL_M1_PROJECT_ID = "local:m1:a1b2c3d4";

describe("machine-scoped agent/terminal identifiers and project identifiers", () => {
  it("accepts machine codes, machine-scoped agent/terminal ids, and github/local project ids", () => {
    expect(MachineCodeSchema.safeParse("m1").success).toBe(true);
    expect(MachineCodeSchema.safeParse("box").success).toBe(true);
    expect(AgentIdSchema.safeParse("m1:t3").success).toBe(true);
    expect(AgentIdSchema.safeParse("box:t3").success).toBe(true);
    expect(TerminalIdSchema.safeParse("box:t3").success).toBe(true);
    expect(GitHubProjectIdSchema.safeParse(GH_PROJECT_ID).success).toBe(true);
    expect(LocalProjectIdSchema.safeParse(LOCAL_M1_PROJECT_ID).success).toBe(
      true,
    );
    expect(ProjectIdSchema.safeParse(GH_PROJECT_ID).success).toBe(true);
    expect(ProjectIdSchema.safeParse(LOCAL_M1_PROJECT_ID).success).toBe(true);
    expect(extractMachineCode("box:t3")).toBe("box");
    expect(extractMachineCode("t3")).toBe("");
    expect(isScopedToMachine("box:t3", "box")).toBe(true);
    expect(extractLocalProjectMachineCode(GH_PROJECT_ID)).toBeNull();
    expect(extractLocalProjectMachineCode(LOCAL_M1_PROJECT_ID)).toBe("m1");
    expect(isProjectCompatibleWithMachine(GH_PROJECT_ID, "box")).toBe(true);
    expect(isProjectCompatibleWithMachine(LOCAL_M1_PROJECT_ID, "m1")).toBe(true);
    expect(isProjectCompatibleWithMachine(LOCAL_M1_PROJECT_ID, "box")).toBe(
      false,
    );
  });

  it("rejects bare terminal ids, raw paths, hostnames, and malformed project ids", () => {
    for (const bad of ["M1", "host.local", "192.168.1.1", "box/t3"]) {
      expect(MachineCodeSchema.safeParse(bad).success).toBe(false);
    }
    for (const bad of ["t3", "box/t3", "M1:t3", "m1:"]) {
      expect(AgentIdSchema.safeParse(bad).success).toBe(false);
    }
    const badProjectIds = [
      "/home/dev/orca-board",
      "~/projects/orca-board",
      "C:\\projects\\orca-board",
      "./orca-board",
      "../orca-board",
      "m1:proj-orca",
      "gh:Owner/Repo",
      "gh:ng-technology-llc/orca-board.git",
      "gh:ng-technology-llc/..",
      "local:m1:/tmp/dir",
    ];
    for (const bad of badProjectIds) {
      expect(ProjectIdSchema.safeParse(bad).success).toBe(false);
    }
  });
});
