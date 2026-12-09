// @vitest-environment happy-dom
import {
  AgentIdSchema,
  MachineCodeSchema,
  RemoteRepoProjectIdSchema,
  TerminalIdSchema,
  type AgentSummary,
} from "@orca-board/contract";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AgentRow } from "./AgentRow.tsx";

afterEach(() => {
  cleanup();
});

function makeAgent(isolationMode?: AgentSummary["isolationMode"]): AgentSummary {
  return {
    id: AgentIdSchema.parse("m1:term-role-1"),
    terminalId: TerminalIdSchema.parse("m1:term-role-1"),
    machineCode: MachineCodeSchema.parse("m1"),
    machineLabel: null,
    projectId: RemoteRepoProjectIdSchema.parse("repo:0123456789abcdef01234567"),
    name: "worker-1",
    provider: "agy",
    status: "working",
    waitingKind: null,
    statusSince: "2026-12-07T15:00:00.000Z",
    activity: "Implementing feature",
    turnSeq: 1,
    ...(isolationMode !== undefined ? { isolationMode } : {}),
  };
}

describe("AgentRow unisolated role badge (decisions #52/#55)", () => {
  it("renders a prominent unisolated badge when isolationMode is owner_account_degraded", () => {
    render(
      <ul>
        <AgentRow
          locale="zh-CN"
          agent={makeAgent("owner_account_degraded")}
          referenceNowMs={Date.parse("2026-12-07T15:01:00.000Z")}
          isMarkingRead={false}
          isSelected={false}
          onMarkRead={vi.fn()}
          onSelectAgent={vi.fn()}
        />
      </ul>,
    );
    const badge = screen.getByTestId("agent-unisolated-badge");
    expect(badge.textContent).toBe("未隔离");
  });

  it("omits the unisolated badge for isolated ai_account or standard agents", () => {
    render(
      <ul>
        <AgentRow
          locale="en"
          agent={makeAgent("ai_account")}
          referenceNowMs={Date.parse("2026-12-07T15:01:00.000Z")}
          isMarkingRead={false}
          isSelected={false}
          onMarkRead={vi.fn()}
          onSelectAgent={vi.fn()}
        />
      </ul>,
    );
    expect(screen.queryByTestId("agent-unisolated-badge")).toBeNull();
  });
});
