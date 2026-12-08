// @vitest-environment happy-dom
import type { IsolationStatusOutput } from "@orca-board/contract";
import { cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { IsolationBanner } from "./IsolationBanner.tsx";

afterEach(() => {
  cleanup();
});

const FAILED_STATUS: IsolationStatusOutput = {
  serverTime: "2026-12-07T12:00:00.000Z",
  state: "unisolated_check_failed",
  aiAccountInstalled: true,
  selfCheckPassed: false,
  bannerRed: true,
  machineCode: "m2",
  machineLabel: "orca-ai",
  checkedAt: "2026-12-07T12:00:00.000Z",
  failedCheckName: "network_isolation",
  checks: [
    { name: "owner_loopback_port_blocked", status: "fail", code: "loopback_probe_reachable" },
  ],
};

const ISOLATED_STATUS: IsolationStatusOutput = {
  serverTime: "2026-12-07T12:00:00.000Z",
  state: "isolated",
  aiAccountInstalled: true,
  selfCheckPassed: true,
  bannerRed: false,
  machineCode: "m2",
  machineLabel: "orca-ai",
  checkedAt: "2026-12-07T12:00:00.000Z",
  failedCheckName: null,
  checks: [
    { name: "owner_loopback_port_blocked", status: "pass", code: "blocked" },
  ],
};

it("shows a red alert banner with failed check detail and triggers recheck", async () => {
  const user = userEvent.setup();
  const onRecheck = vi.fn();
  render(
    <IsolationBanner
      locale="zh-CN"
      status={FAILED_STATUS}
      isRechecking={false}
      onRecheck={onRecheck}
    />,
  );
  const banner = screen.getByTestId("isolation-red-banner");
  expect(banner.className).toContain("alert-banner--error");
  expect(banner.textContent).toContain("owner_loopback_port_blocked");
  await user.click(screen.getByTestId("isolation-recheck-button"));
  expect(onRecheck).toHaveBeenCalledTimes(1);
});

it("renders nothing when isolation self-check passed", () => {
  const { container } = render(
    <IsolationBanner
      locale="en"
      status={ISOLATED_STATUS}
      isRechecking={false}
      onRecheck={() => {
        /* noop */
      }}
    />,
  );
  expect(container.innerHTML).toBe("");
});
