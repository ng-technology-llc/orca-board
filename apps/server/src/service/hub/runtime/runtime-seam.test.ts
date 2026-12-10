import { AgentIdSchema, ProjectIdSchema, TerminalIdSchema, WorkGroupIdSchema } from "@orca-board/contract";
import { describe, expect, it, vi } from "vitest";
import type { HerdrDispatchPort } from "../../../adapters/herdr-dispatch.ts";
import type { HubRoleRuntimeCapabilities, HubRoleRuntimeFactory } from "./index.ts";

function buildSeamRuntimeFactory(): HubRoleRuntimeFactory {
  return ({ herdrDispatch }) => ({
    getAgentRuntimeSnapshot: () => null,
    dispatchWake: async (batch) => {
      if (batch.terminalId === null) return { delivered: false, reason: "missing_terminal" };
      await herdrDispatch.sendToTerminal({
        terminal: batch.terminalId,
        text: `wake:${batch.wakeId}`,
      });
      return { delivered: true };
    },
    confirmWakeRead: () => Promise.resolve(true),
    stopRoleForBreaker: () => Promise.resolve(),
    respawnLostRole: async (params) => {
      const res = await herdrDispatch.runTerminal({
        name: params.roleSlotKey,
        cwd: "/workspace/project",
        argv: ["claude"],
      });
      return {
        kind: "spawned" as const,
        agentId: AgentIdSchema.parse(`m1:${res.address}`),
        terminalId: TerminalIdSchema.parse(`m1:${res.address}`),
      };
    },
  });
}

describe("service/hub/runtime ADR 0022 capability seam", () => {
  it("compiles a HubRoleRuntimePort implementation backed by HerdrDispatchPort under runtime/", async () => {
    const sendToTerminal = vi.fn<HerdrDispatchPort["sendToTerminal"]>().mockResolvedValue({ turn: 1 });
    const runTerminal = vi.fn<HerdrDispatchPort["runTerminal"]>().mockResolvedValue({
      address: "term-role-1",
      parent: null,
      labels: {},
      argv: ["claude"],
      cwd: "/workspace/project",
      state: "live",
      created_ms: 1,
      title: "worker",
      turn: 0,
      reported: true,
    });

    const capabilities: HubRoleRuntimeCapabilities = { herdrDispatch: { sendToTerminal, runTerminal } };
    const runtime = buildSeamRuntimeFactory()(capabilities);
    const projectId = ProjectIdSchema.parse("repo:0123456789abcdef");
    const workGroupId = WorkGroupIdSchema.parse("m1:wg-seam");
    const agentId = AgentIdSchema.parse("m1:term-existing");
    const terminalId = TerminalIdSchema.parse("m1:term-existing");

    const wakeRes = await runtime.dispatchWake({
      wakeId: "wake-1",
      roleSlotKey: `${workGroupId}:worker:101`,
      targetAgentId: agentId,
      terminalId,
      projectId,
      workGroupId,
      issueNumber: 101,
      targetRole: "worker",
      messageIds: ["msg-1"],
      ruleIds: ["rule-1"],
      triggerEvents: ["plan_submitted"],
      promptTemplateKeys: ["worker.assign"],
      messages: [],
    });
    expect(wakeRes).toEqual({ delivered: true });
    expect(sendToTerminal).toHaveBeenCalledWith({ terminal: "m1:term-existing", text: "wake:wake-1" });

    const spawned = await runtime.respawnLostRole?.({
      roleSlotKey: `${workGroupId}:worker:101`,
      projectId,
      workGroupId,
      issueNumber: 101,
      role: "worker",
    });
    expect(spawned?.kind === "spawned" ? spawned.terminalId : null).toBe("m1:term-role-1");
    expect(runTerminal).toHaveBeenCalledWith({
      name: `${workGroupId}:worker:101`,
      cwd: "/workspace/project",
      argv: ["claude"],
    });
  });
});
