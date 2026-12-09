import { describe, expect, it } from "vitest";
import {
  AgentIdSchema,
  LOCAL_MACHINE_CODE,
  LocalProjectIdSchema,
  MachineCodeSchema,
  ProjectIdSchema,
  RemoteRepoProjectIdSchema,
  TerminalIdSchema,
  WorkGroupIdSchema,
  extractLocalProjectMachineCode,
  extractMachineCode,
  isProjectCompatibleWithMachine,
  isScopedToMachine,
} from "../index.ts";

const REMOTE_PROJECT_ID = "repo:0123456789abcdef01234567";
const LOCAL_M1_PROJECT_ID = "local:m1:fedcba9876543210fedcba98";

const BAD_MACHINES = [
  "m0",
  "m01",
  "M1",
  "box",
  "MacMini",
  "dev.lan",
  "10.0.0.7",
  "m1/t3",
] as const;

const BAD_AGENT_IDS = ["t3", "box:t3", "box/t3", "m0:t3", "M1:t3", "m1:"] as const;

const BAD_PROJECT_IDS = [
  "/home/dev/orca-board",
  "~/projects/orca-board",
  "C:\\projects\\orca-board",
  "./orca-board",
  "../orca-board",
  "gh:ng-technology-llc/orca-board",
  "repo:short",
  "repo:ABCDEF0123456789",
  "local:box:0123456789abcdef",
  "local:m0:0123456789abcdef",
  "local:m1:/tmp/dir",
] as const;

describe("machine-scoped identifiers and opaque project identifiers", () => {
  it("accepts immutable machine codes m1/m2, scoped ids, and opaque project ids", () => {
    expect(LOCAL_MACHINE_CODE).toBe("m1");
    for (const mc of ["m1", "m2", "m999999"]) {
      expect(MachineCodeSchema.safeParse(mc).success).toBe(true);
    }
    expect(AgentIdSchema.safeParse("m1:t3").success).toBe(true);
    expect(AgentIdSchema.safeParse("m2:t3").success).toBe(true);
    expect(TerminalIdSchema.safeParse("m2:t3").success).toBe(true);
    expect(WorkGroupIdSchema.safeParse("m1:wg-42").success).toBe(true);
    expect(RemoteRepoProjectIdSchema.safeParse(REMOTE_PROJECT_ID).success).toBe(true);
    expect(LocalProjectIdSchema.safeParse(LOCAL_M1_PROJECT_ID).success).toBe(true);
    expect(ProjectIdSchema.safeParse(REMOTE_PROJECT_ID).success).toBe(true);
    expect(ProjectIdSchema.safeParse(LOCAL_M1_PROJECT_ID).success).toBe(true);
    expect(extractMachineCode("m2:t3")).toBe("m2");
    expect(extractMachineCode("t3")).toBe("");
    expect(isScopedToMachine("m2:t3", "m2")).toBe(true);
    expect(extractLocalProjectMachineCode(REMOTE_PROJECT_ID)).toBeNull();
    expect(extractLocalProjectMachineCode(LOCAL_M1_PROJECT_ID)).toBe("m1");
    expect(isProjectCompatibleWithMachine(REMOTE_PROJECT_ID, "m2")).toBe(true);
    expect(isProjectCompatibleWithMachine(LOCAL_M1_PROJECT_ID, "m1")).toBe(true);
    expect(isProjectCompatibleWithMachine(LOCAL_M1_PROJECT_ID, "m2")).toBe(false);
  });

  it("rejects hc machine names, m0, bare terminal ids, raw paths, and non-opaque project ids", () => {
    for (const bad of BAD_MACHINES) {
      expect(MachineCodeSchema.safeParse(bad).success).toBe(false);
    }
    for (const bad of BAD_AGENT_IDS) {
      expect(AgentIdSchema.safeParse(bad).success).toBe(false);
    }
    for (const bad of BAD_PROJECT_IDS) {
      expect(ProjectIdSchema.safeParse(bad).success).toBe(false);
    }
  });
});
