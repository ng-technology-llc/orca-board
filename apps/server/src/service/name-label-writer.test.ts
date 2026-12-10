import { expect, it } from "vitest";
import { fakeHcExecResult } from "../adapters/herdr-exec-test-fixture.ts";
import { HerdrRpcError } from "../adapters/herdr-connection.ts";
import type {
  HerdrClientPort,
  HerdrSetTerminalLabelsParams,
  HerdrTerminal,
} from "../adapters/herdr-types.ts";
import { ORCA_NAME_LABEL } from "./board-helpers.ts";
import { HerdrLabelWriterUnavailableError, NameLabelWriter } from "./name-label-writer.ts";
import { extractPlainTerminalDisplayName, resolveAgentDisplayParts } from "./status-calculator.ts";

function makeTerminal(overrides: Partial<HerdrTerminal> = {}): HerdrTerminal {
  return {
    address: "t2",
    name: null,
    parent: null,
    labels: {},
    argv: ["claude"],
    cwd: "/workspace/demo-repo",
    state: "live",
    created_ms: 1_700_000_000_000,
    title: "",
    turn: 1,
    reported: true,
    status: null,
    ...overrides,
  };
}

class StubLabelHerdrClient implements HerdrClientPort {
  connected = true;
  readonly calls: HerdrSetTerminalLabelsParams[] = [];
  impl: ((params: HerdrSetTerminalLabelsParams) => Promise<HerdrTerminal>) | null = null;

  start() { return Promise.resolve(); }
  listTerminals() { return Promise.resolve({ terminals: [], hidden_finished: 0, machines: [] }); }
  listMachines() { return Promise.resolve([]); }
  execOnMachine() { return Promise.resolve(fakeHcExecResult({ ms: 1 })); }
  close() { return Promise.resolve(); }
  isConnected() { return this.connected; }
  setTerminalLabels(params: HerdrSetTerminalLabelsParams): Promise<HerdrTerminal> {
    this.calls.push(params);
    if (this.impl !== null) return this.impl(params);
    return Promise.resolve(makeTerminal({
      address: params.terminal,
      labels: { [ORCA_NAME_LABEL]: params.labels[ORCA_NAME_LABEL] ?? "" },
    }));
  }
}

it("NameLabelWriter serializes writes per address and still runs later writes after an RPC failure", async () => {
  const client = new StubLabelHerdrClient();
  const writer = new NameLabelWriter(client);
  let resolveFirst!: () => void;
  const firstGate = new Promise<void>((resolve) => { resolveFirst = resolve; });
  client.impl = async (params) => {
    if (params.labels[ORCA_NAME_LABEL] === "first-fail") {
      await firstGate;
      throw new HerdrRpcError(-32000, "remote offline", { kind: "unavailable" });
    }
    return makeTerminal({ address: params.terminal, labels: { ...params.labels } });
  };

  const first = writer.writeName("box2/t1", "first-fail");
  const second = writer.writeName("box2/t1", "second-ok");
  expect(client.calls).toHaveLength(1);

  resolveFirst();
  await expect(first).rejects.toThrow("remote offline");
  const updated = await second;
  expect(updated.labels[ORCA_NAME_LABEL]).toBe("second-ok");
  expect(client.calls.map((c) => c.labels[ORCA_NAME_LABEL])).toEqual(["first-fail", "second-ok"]);
});

it("NameLabelWriter rejects immediately when disconnected or stopping", async () => {
  const client = new StubLabelHerdrClient();
  const writer = new NameLabelWriter(client);
  client.connected = false;
  await expect(writer.writeName("t1", "alpha")).rejects.toBeInstanceOf(HerdrLabelWriterUnavailableError);

  client.connected = true;
  writer.markStopping();
  await expect(writer.writeName("t1", "alpha")).rejects.toBeInstanceOf(HerdrLabelWriterUnavailableError);
});

it("resolveAgentDisplayParts follows 4-tier fallback and keeps plain terminal names unchanged", () => {
  expect(resolveAgentDisplayParts(makeTerminal({
    name: "raw-name",
    labels: { where: "main / tab", [ORCA_NAME_LABEL]: "  custom title  " },
  }), "claude_code")).toEqual({ name: "custom title", customName: "custom title", defaultFolderName: null });

  expect(resolveAgentDisplayParts(makeTerminal({
    name: "t2",
    labels: { where: "修复登录页" },
  }), "claude_code")).toEqual({ name: "修复登录页", customName: null, defaultFolderName: null });

  expect(resolveAgentDisplayParts(makeTerminal({
    address: "t13",
    name: "t13p",
    cwd: "/home/alice/repo-beta",
    labels: {},
  }), "claude_code", "/home/alice")).toEqual({
    name: "Claude Code · repo-beta",
    customName: null,
    defaultFolderName: "repo-beta",
  });

  expect(extractPlainTerminalDisplayName(makeTerminal({ address: "t2", name: "   " }))).toBe("t2");
  expect(extractPlainTerminalDisplayName(makeTerminal({ address: "box2/t9", name: "shell" }))).toBe("shell");
});
